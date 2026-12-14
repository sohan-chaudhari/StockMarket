from flask import Blueprint

from .metrics import metrics_response

metrics_bp = Blueprint("metrics", __name__)


@metrics_bp.route("/api/metrics", methods=["GET"])
def metrics():
    return metrics_response()
