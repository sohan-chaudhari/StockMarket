"""
Telegram Notifier
Broadcasts algorithmic option signals to a specific Telegram community group.
Includes anti-spam state retention.
"""

import logging
from datetime import datetime

import requests

logger = logging.getLogger(__name__)


class TelegramNotifier:
    def __init__(self, bot_token: str = None, chat_id: str = None):
        self.bot_token = bot_token
        self.chat_id = chat_id

        # State retention to prevent spamming
        self.last_broadcasted_signal_id = None

    def _is_enabled(self):
        return bool(
            self.bot_token
            and self.chat_id
            and self.bot_token != "YOUR_TELEGRAM_BOT_TOKEN"
            and "${" not in self.bot_token
        )

    def broadcast_signal(self, result: dict):
        """
        Broadcasts a signal if it is new and meets the threshold.
        """
        if not self._is_enabled():
            return

        signal = result.get("signal", "NO_SIGNAL")
        if signal == "NO_SIGNAL" or signal == "WAIT":
            return

        # Create a unique ID for this specific signal state
        # E.g., "BUY_PE_25600"
        top_opp = result.get("top_opportunity")
        spr = result.get("spread_details")
        if top_opp:
            signal_id = f"{signal}_{int(top_opp['strike'])}_{top_opp['type']}"
        elif spr and "call_leg" in spr:
            signal_id = f"{signal}_{spr['call_leg']['strikePrice']}_{spr['put_leg']['strikePrice']}"
        else:
            signal_id = signal

        # Anti-Spam Check: Don't send if we just sent this exact signal
        if signal_id == self.last_broadcasted_signal_id:
            logger.debug(f"Telegram Anti-Spam: Skipping duplicate broadcast for {signal_id}")
            return

        # It's a new signal! Format the message
        message = self._format_message(result)

        try:
            url = f"https://api.telegram.org/bot{self.bot_token}/sendMessage"
            payload = {
                "chat_id": self.chat_id,
                "text": message,
                "parse_mode": "HTML",
                "disable_web_page_preview": True,
            }

            response = requests.post(url, json=payload, timeout=10)
            if response.status_code == 200:
                logger.info(f"✅ Telegram Broadcast Sent: {signal_id}")
                self.last_broadcasted_signal_id = signal_id  # Update state
            else:
                logger.error(f"Telegram API Error {response.status_code}: {response.text}")

        except Exception as e:
            logger.error(f"Failed to send Telegram broadcast: {e}")

    def _format_message(self, result: dict) -> str:
        """Formats the ELITE Institutional HTML message for Telegram."""
        signal = result.get("signal", "NO_SIGNAL")
        tier = result.get("tier", "STANDARD")
        action_steps = result.get("action_steps", [])
        bd = result.get("breakdown", {})
        score = result.get("total_score", 0)
        entry_prices = result.get("entry_prices", {})
        exit_strategy = result.get("exit_strategy", {})

        tier_emoji = "🎯" if "SNIPER" in tier else "⚡" if "STANDARD" in tier else "🌾"
        signal_emoji = "🚀" if "BUY" in signal else "⚖️"

        target_strike = result.get("target_strike", signal.replace("_", " "))

        msg = f"<b>{signal_emoji} {tier} ALPHA SIGNAL: {target_strike} {tier_emoji}</b>\n"
        msg += "───────────────────\n"
        msg += f"<b>Conviction:</b> {score:.1f}/100\n"
        msg += f"<b>SMC Quality:</b> {bd.get('structure_quality', 0):.0f}%\n"
        msg += f"<b>IV Context:</b> <code>{bd.get('iv_context', 'NORMAL')}</code>\n"


        # ── Entry Prices (3-Tier) ─────────────────────────────
        _entries = entry_prices.get("entries", {})
        if _entries and any(e.get("price", 0) > 0 for e in _entries.values()):
            msg += "\n<b>📈 OPTIMAL ENTRY:</b>\n"
            for _name in ("chase", "optimal", "pullback"):
                _e = _entries.get(_name, {})
                _p = _e.get("price", 0)
                _fp = _e.get("fill_probability", 0)
                _act = "◀ ACTIVE" if _e.get("is_active") else ""
                if _p > 0:
                    msg += f"• {_name.upper()}: ₹{_p:.1f} (fill {_fp}%) {_act}\n"

        # ── Exit Strategy ────────────────────────────────────
        if exit_strategy:
            _ep = exit_strategy.get("entry_price", 0)
            _tp = exit_strategy.get("target_price", 0)
            _sl = exit_strategy.get("stop_loss", 0)
            _tr = exit_strategy.get("trailing_sl", 0)
            _rr = exit_strategy.get("rr_ratio", 0)
            _gp = exit_strategy.get("expected_gain_pct", 0)
            _pr = exit_strategy.get("probability_pct", 50)
            if _ep > 0:
                msg += "\n<b>🎯 EXIT STRATEGY:</b>\n"
                msg += f"• Target: ₹{_tp:.0f} | SL: ₹{_sl:.0f} | R:R 1:{_rr:.1f}\n"
                msg += f"• Gain: {_gp:.0f}% | Prob: {_pr}% | Trail @ ₹{_tr:.0f}\n"
                _fvg_zone = exit_strategy.get("fvg_nifty_zone", "N/A")
                _fvg_count = len(exit_strategy.get("fvg_targets", []))
                if _fvg_zone != "N/A":
                    msg += f"• FVG Zone: NIFTY {_fvg_zone} ({_fvg_count} level{'s' if _fvg_count != 1 else ''})\n"

        msg += "\n<b>⚙️ STRATEGIC STEPS:</b>\n"
        for step in action_steps:
            msg += f"• <code>{step}</code>\n"

        msg += "\n<b>📊 EDGE CONFLUENCE:</b>\n"
        pros = result.get("pros", [])[:4]  # Top 4 pros
        for pro in pros:
            msg += f"• {pro}\n"

        msg += f"\n<i>Ref: {datetime.now().strftime('%H:%M:%S')} | SNIPE ALPHA V2</i>"
        return msg
