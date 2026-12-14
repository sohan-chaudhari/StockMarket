"""Locust load test for SSE endpoint.

Usage:
    locust -f tests/load/locustfile.py --headless -u 50 -r 10 --run-time 60s
"""

from locust import HttpUser, between, task


class SSEUser(HttpUser):
    wait_time = between(1, 3)

    @task
    def sse_stream(self):
        with self.client.get(
            "/api/price_stream",
            stream=True,
            catch_response=True,
            headers={"Authorization": "Bearer test"},
        ) as resp:
            if resp.status_code != 200:
                resp.failure(f"Status {resp.status_code}")
                return
            import time

            start = time.time()
            for i, _ in enumerate(resp.iter_lines()):
                if i >= 3 or time.time() - start > 5:
                    break
            resp.success()
