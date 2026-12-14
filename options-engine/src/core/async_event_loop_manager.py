"""
AsyncEventLoopManager - Persistent event loop for background tasks.

Solves the problem where asyncio.create_task() fails in Flask request context
because the event loop closes after the request completes.

Architecture:
- Single persistent event loop running in a background thread
- All async tasks (price polling, hedge suggestions) run here
- Survives request lifecycle and multiple API calls
- Thread-safe registration and tracking of tasks
"""

import asyncio
import logging
import threading
import time
from datetime import datetime
from typing import Any

logger = logging.getLogger(__name__)


class AsyncEventLoopManager:
    """Manages persistent event loop for position polling and other background tasks."""

    _instance = None
    _lock = threading.Lock()

    def __new__(cls):
        """Singleton pattern - only one event loop manager"""
        if cls._instance is None:
            with cls._lock:
                if cls._instance is None:
                    cls._instance = super().__new__(cls)
                    cls._instance._initialized = False
        return cls._instance

    def __init__(self):
        """Initialize the event loop manager (singleton)"""
        if self._initialized:
            return

        self._initialized = True
        self.loop = None
        self.thread = None
        self.tasks = {}  # {task_id: {'task': Task, 'created_at': datetime, 'position_id': str}}
        self._tasks_lock = threading.Lock()
        self.running = False
        self._start_loop()

    def _start_loop(self):
        """Start the persistent event loop in a background thread"""
        self.thread = threading.Thread(target=self._run_loop, daemon=True, name="AsyncEventLoop")
        self.thread.start()

        # Wait for loop to be ready
        timeout = 5
        start = time.time()
        while self.loop is None and (time.time() - start) < timeout:
            time.sleep(0.01)

        if self.loop:
            logger.info("✅ AsyncEventLoopManager initialized - persistent event loop running")
        else:
            logger.error("❌ Failed to start persistent event loop")

    def _run_loop(self):
        """Run the event loop (executed in background thread)"""
        try:
            self.loop = asyncio.new_event_loop()
            asyncio.set_event_loop(self.loop)
            self.running = True
            logger.info("🔄 Persistent event loop started in background thread")
            self.loop.run_forever()
        except Exception as e:
            logger.error(f"❌ Event loop failed: {e}")
            self.running = False

    def create_task(self, coro, task_id: str | None = None, position_id: str | None = None):
        """
        Create an async task in the persistent event loop.

        Args:
            coro: Coroutine to run
            task_id: Optional unique task identifier
            position_id: Optional position ID this task monitors

        Returns:
            concurrent.futures.Future object

        Raises:
            RuntimeError: If event loop not running
        """
        if not self.running or self.loop is None:
            raise RuntimeError("Event loop not running")

        # Create task in the persistent loop
        # This returns a concurrent.futures.Future, NOT the coroutine result
        future = asyncio.run_coroutine_threadsafe(coro, self.loop)

        # Track the future (don't wait for result!)
        if task_id:
            with self._tasks_lock:
                self.tasks[task_id] = {
                    "future": future,
                    "created_at": datetime.now(),
                    "position_id": position_id,
                    "status": "running",
                }
            logger.info(f"📍 Task created: {task_id} (position: {position_id})")

        return future

    def cancel_task(self, task_id: str) -> bool:
        """Cancel a task by ID"""
        with self._tasks_lock:
            if task_id not in self.tasks:
                logger.warning(f"Task not found: {task_id}")
                return False
            future = self.tasks[task_id]["future"]
            self.tasks[task_id]["status"] = "cancelled"
        future.cancel()
        logger.info(f"🛑 Task cancelled: {task_id}")
        return True

    def get_task_status(self, task_id: str) -> dict[str, Any] | None:
        """Get status of a task"""
        with self._tasks_lock:
            if task_id not in self.tasks:
                return None
            task_info = self.tasks[task_id]
            future = task_info["future"]
            position_id = task_info["position_id"]
            created_at = str(task_info["created_at"])
            status = task_info["status"]

        return {
            "task_id": task_id,
            "position_id": position_id,
            "created_at": created_at,
            "status": status,
            "is_running": not future.done(),
            "has_exception": future.done() and future.exception() is not None,
        }

    def get_all_tasks(self) -> dict[str, dict[str, Any]]:
        """Get status of all tracked tasks"""
        with self._tasks_lock:
            tasks_snapshot = dict(self.tasks)
        result = {}
        for task_id, task_info in tasks_snapshot.items():
            future = task_info["future"]
            result[task_id] = {
                "position_id": task_info["position_id"],
                "created_at": str(task_info["created_at"]),
                "status": task_info["status"],
                "is_running": not future.done(),
                "has_exception": future.done() and future.exception() is not None,
            }
        return result

    def get_tasks_for_position(self, position_id: str):
        """Get all tasks monitoring a specific position"""
        with self._tasks_lock:
            return [
                task_id for task_id, info in self.tasks.items() if info["position_id"] == position_id
            ]

    def cleanup_task(self, task_id: str):
        """Clean up a completed or cancelled task"""
        with self._tasks_lock:
            if task_id in self.tasks:
                del self.tasks[task_id]
                logger.info(f"🧹 Task cleaned up: {task_id}")

    def shutdown(self):
        """Gracefully shutdown the event loop"""
        logger.info("Shutting down AsyncEventLoopManager...")

        # Cancel all tasks
        with self._tasks_lock:
            task_ids = list(self.tasks.keys())
        for task_id in task_ids:
            try:
                self.cancel_task(task_id)
            except Exception as e:
                logger.error(f"Error cancelling task {task_id}: {e}")

        # Stop the loop
        if self.loop and self.running:
            self.loop.call_soon_threadsafe(self.loop.stop)
            self.running = False

            # Wait for thread to finish
            if self.thread:
                self.thread.join(timeout=5)

        logger.info("✅ AsyncEventLoopManager shutdown complete")


# Global instance for use across application
_async_loop_manager = None


def get_async_loop_manager() -> AsyncEventLoopManager:
    """Get or create the singleton AsyncEventLoopManager"""
    global _async_loop_manager
    if _async_loop_manager is None:
        _async_loop_manager = AsyncEventLoopManager()
    return _async_loop_manager


def initialize_async_event_loop():
    """Initialize the global async event loop manager (call on app startup)"""
    manager = get_async_loop_manager()
    logger.info("✅ Async event loop initialized")
    return manager
