import os

# Tests start with no sample listings.
os.environ["PLATERELAY_SAMPLES"] = "0"
# The legacy suite exercises the explicit demo role-switching (X-User-Id).
# The production default in app.py remains OFF; new auth tests opt out with
# PLATERELAY_DEMO_AUTH=0 and verify real server-side sessions.
os.environ["PLATERELAY_DEMO_AUTH"] = "1"
