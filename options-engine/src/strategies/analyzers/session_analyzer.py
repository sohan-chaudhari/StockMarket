from datetime import datetime

import pytz


def detect_session_context() -> str:
    ist = pytz.timezone("Asia/Kolkata")
    now_ist = datetime.now(ist)
    total_min = now_ist.hour * 60 + now_ist.minute
    if total_min < 555:
        return "PRE_MARKET"
    elif total_min < 630:
        return "OPENING_FLUSH"
    elif total_min < 870:
        return "MID_SESSION"
    elif total_min < 930:
        return "CLOSE"
    else:
        return "POST_MARKET"
