from datetime import datetime, timedelta

import pytz


def last_complete_trading_day_cutoff():
    """
    Return naive datetime (IST) of the last complete trading day's 3:30 PM close (end of market hours).
     - Before 3:45 PM IST on a trading day → yesterday's close
    - After 3:45 PM IST on a trading day → today's close (market complete)
    - Weekend → previous Friday's close
    """
    ist = pytz.timezone("Asia/Kolkata")
    now_ist = datetime.now(ist)

    if now_ist.weekday() >= 5:
        days_back = now_ist.weekday() - 4
        cutoff_ist = now_ist - timedelta(days=days_back)
    elif now_ist.hour > 15 or (now_ist.hour == 15 and now_ist.minute >= 45):
        cutoff_ist = now_ist
    else:
        cutoff_ist = now_ist - timedelta(days=1)
        while cutoff_ist.weekday() >= 5:
            cutoff_ist -= timedelta(days=1)

    cutoff_ist = cutoff_ist.replace(hour=15, minute=30, second=0, microsecond=0)
    return cutoff_ist.astimezone(pytz.utc).replace(tzinfo=None) + timedelta(hours=5, minutes=30)
