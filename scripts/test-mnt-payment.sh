#!/usr/bin/env bash
# test-mnt-payment.sh — End-to-end MNT payment flow test (mock mode)
#
# Prerequisites:
#   - Server running with GIN_MODE=debug MNT_PAY_ENABLED=true (no key needed)
#   - jq installed  (brew install jq)
#   - curl installed
#
# Usage:
#   export MNT_TEST_USERNAME=admin
#   export MNT_TEST_PASSWORD=yourpassword
#   bash scripts/test-mnt-payment.sh
#
# Optional overrides:
#   MNT_TEST_BASE_URL  (default: http://localhost:3000)

set -euo pipefail

BASE_URL="${MNT_TEST_BASE_URL:-http://localhost:3000}"
USERNAME="${MNT_TEST_USERNAME:-}"
PASSWORD="${MNT_TEST_PASSWORD:-}"
COOKIE_JAR="$(mktemp /tmp/mnt-test-cookies.XXXXXX)"

PASS=0
FAIL=0

cleanup() { rm -f "$COOKIE_JAR"; }
trap cleanup EXIT

# ── helpers ──────────────────────────────────────────────────────────────────

ok()   { echo "  ✅ PASS: $*"; ((PASS++)) || true; }
fail() { echo "  ❌ FAIL: $*"; ((FAIL++)) || true; }

assert_eq() {
  local label="$1" got="$2" want="$3"
  if [[ "$got" == "$want" ]]; then ok "$label"; else fail "$label — got '$got', want '$want'"; fi
}

assert_ne() {
  local label="$1" got="$2" notwant="$3"
  if [[ "$got" != "$notwant" ]]; then ok "$label"; else fail "$label — got '$got', must not equal '$notwant'"; fi
}

assert_false() {
  local label="$1" got="$2"
  if [[ "$got" == "false" || "$got" == "null" || -z "$got" ]]; then ok "$label"; else fail "$label — got '$got', want false/null"; fi
}

curl_post_json() {
  curl -s -b "$COOKIE_JAR" -c "$COOKIE_JAR" \
    -H "Content-Type: application/json" \
    -X POST "$BASE_URL$1" \
    -d "$2"
}

curl_post_form() {
  curl -s -b "$COOKIE_JAR" -c "$COOKIE_JAR" \
    -X POST "$BASE_URL$1" \
    --data-urlencode "$2"
}

curl_get() {
  curl -s -b "$COOKIE_JAR" -c "$COOKIE_JAR" \
    -X GET "$BASE_URL$1"
}

# ── step 0: check dependencies ───────────────────────────────────────────────

echo ""
echo "=== MNT Payment End-to-End Test ==="
echo "Base URL: $BASE_URL"
echo ""

if ! command -v jq &>/dev/null; then
  echo "ERROR: jq is required. Install with: brew install jq"
  exit 1
fi

if [[ -z "$USERNAME" || -z "$PASSWORD" ]]; then
  echo "ERROR: Set MNT_TEST_USERNAME and MNT_TEST_PASSWORD before running."
  exit 1
fi

# ── step 1: login ────────────────────────────────────────────────────────────

echo "--- Step 1: Login"
LOGIN_RESP=$(curl_post_json "/api/user/login" \
  "{\"username\":\"$USERNAME\",\"password\":\"$PASSWORD\"}")

LOGIN_SUCCESS=$(echo "$LOGIN_RESP" | jq -r '.success // false')
assert_eq "Login succeeds" "$LOGIN_SUCCESS" "true"

if [[ "$LOGIN_SUCCESS" != "true" ]]; then
  echo "Cannot continue without a valid session. Check credentials."
  exit 1
fi

USER_ID=$(echo "$LOGIN_RESP" | jq -r '.data.id // empty')
echo "  Logged in as user_id=$USER_ID"

# ── step 2: create 10 000 MNT order ─────────────────────────────────────────

echo ""
echo "--- Step 2: Create 10,000 MNT order"
CREATE_RESP=$(curl_post_json "/api/user/mnt/pay" '{"amount_mnt":10000}')

CREATE_SUCCESS=$(echo "$CREATE_RESP" | jq -r '.success // false')
ORDER_NO=$(echo "$CREATE_RESP" | jq -r '.data.order_no // empty')

assert_eq  "Create order: success=true"     "$CREATE_SUCCESS" "true"
assert_ne  "Create order: order_no non-empty" "$ORDER_NO"    ""

echo "  order_no=$ORDER_NO"

# ── step 3: simulate paid callback ──────────────────────────────────────────

echo ""
echo "--- Step 3: Simulate paid callback (mock, no signature required in debug mode)"
NOTIFY_RESP=$(curl_post_form "/api/mnt/webhook" "order_no=$ORDER_NO")
assert_eq "Webhook returns 'success'" "$NOTIFY_RESP" "success"

# ── step 4: query order status ───────────────────────────────────────────────

echo ""
echo "--- Step 4: Query order status"
STATUS_RESP=$(curl_get "/api/user/mnt/status?order_no=$ORDER_NO")
ORDER_STATUS=$(echo "$STATUS_RESP" | jq -r '.data.status // empty')
assert_eq "Order status is 'success'" "$ORDER_STATUS" "success"

# ── step 5: record quota before duplicate callback ───────────────────────────

echo ""
echo "--- Step 5: Record user quota before duplicate callback"
SELF_RESP1=$(curl_get "/api/user/self")
QUOTA_BEFORE=$(echo "$SELF_RESP1" | jq -r '.data.quota // empty')
assert_ne "Quota is a number" "$QUOTA_BEFORE" ""
echo "  quota_before=$QUOTA_BEFORE"

# ── step 6: duplicate callback (idempotency) ─────────────────────────────────

echo ""
echo "--- Step 6: Send identical callback again (idempotency test)"
NOTIFY_RESP2=$(curl_post_form "/api/mnt/webhook" "order_no=$ORDER_NO")
assert_eq "Duplicate webhook also returns 'success'" "$NOTIFY_RESP2" "success"

# ── step 7: quota must not increase again ────────────────────────────────────

echo ""
echo "--- Step 7: Confirm quota was NOT double-credited"
SELF_RESP2=$(curl_get "/api/user/self")
QUOTA_AFTER=$(echo "$SELF_RESP2" | jq -r '.data.quota // empty')
echo "  quota_after=$QUOTA_AFTER"
assert_eq "Quota unchanged after duplicate callback" "$QUOTA_AFTER" "$QUOTA_BEFORE"

# ── step 8: invalid amount rejected ──────────────────────────────────────────

echo ""
echo "--- Step 8: Invalid amount (9999) must be rejected"
BAD_RESP=$(curl_post_json "/api/user/mnt/pay" '{"amount_mnt":9999}')
BAD_SUCCESS=$(echo "$BAD_RESP" | jq -r '.success // false')
assert_false "Invalid amount rejected (success=false)" "$BAD_SUCCESS"

# ── step 9: callback with non-existent order_no ───────────────────────────────

echo ""
echo "--- Step 9: Callback with non-existent order_no must fail"
FAKE_RESP=$(curl_post_form "/api/mnt/webhook" "order_no=MNT_NONEXISTENT_9999")
assert_ne "Non-existent order callback returns error (not 'success')" "$FAKE_RESP" "success"

# ── step 10: signature failure (requires MNT_TEST_SECRET_KEY) ────────────────

echo ""
echo "--- Step 10: Signature failure (skipped unless MNT_TEST_SECRET_KEY is set)"
if [[ -n "${MNT_TEST_SECRET_KEY:-}" ]]; then
  # Create a new order to test against
  SIG_RESP=$(curl_post_json "/api/user/mnt/pay" '{"amount_mnt":10000}')
  SIG_ORDER_NO=$(echo "$SIG_RESP" | jq -r '.data.order_no // empty')
  assert_ne "Create order for sig test" "$SIG_ORDER_NO" ""

  if [[ -n "$SIG_ORDER_NO" ]]; then
    BADSIG_RESP=$(curl_post_form "/api/mnt/webhook" "order_no=$SIG_ORDER_NO&sign=badbadbadbad")
    assert_ne "Bad signature rejected (not 'success')" "$BADSIG_RESP" "success"
  fi
else
  echo "  ⏭ SKIP: MNT_TEST_SECRET_KEY not set — set it to test signature rejection"
fi

# ── step 11: admin mark-as-failed (requires admin session) ───────────────────

echo ""
echo "--- Step 11: Admin mark-as-failed for a pending order"
# Create a fresh pending order (do not pay it)
PEND_RESP=$(curl_post_json "/api/user/mnt/pay" '{"amount_mnt":50000}')
PEND_ORDER_NO=$(echo "$PEND_RESP" | jq -r '.data.order_no // empty')
PEND_SUCCESS=$(echo "$PEND_RESP" | jq -r '.success // false')
assert_eq "Create pending order for mark-fail test" "$PEND_SUCCESS" "true"

if [[ -n "$PEND_ORDER_NO" ]]; then
  # Record quota before mark-failed
  SELF_BEFORE=$(curl_get "/api/user/self")
  QUOTA_MF_BEFORE=$(echo "$SELF_BEFORE" | jq -r '.data.quota // empty')

  # Mark order failed via admin endpoint
  FAIL_RESP=$(curl_post_json "/api/user/topup/mnt/fail" "{\"trade_no\":\"$PEND_ORDER_NO\"}")
  FAIL_SUCCESS=$(echo "$FAIL_RESP" | jq -r '.success // false')
  assert_eq "Admin mark-as-failed succeeds" "$FAIL_SUCCESS" "true"

  # Confirm order status is now 'failed'
  FAIL_STATUS_RESP=$(curl_get "/api/user/mnt/status?order_no=$PEND_ORDER_NO")
  FAIL_STATUS=$(echo "$FAIL_STATUS_RESP" | jq -r '.data.status // empty')
  assert_eq "Order status is 'failed'" "$FAIL_STATUS" "failed"

  # Confirm quota unchanged
  SELF_AFTER=$(curl_get "/api/user/self")
  QUOTA_MF_AFTER=$(echo "$SELF_AFTER" | jq -r '.data.quota // empty')
  assert_eq "Quota unchanged after mark-failed" "$QUOTA_MF_AFTER" "$QUOTA_MF_BEFORE"
else
  echo "  ⏭ SKIP: could not create pending order for mark-fail test"
fi

# ── step 12: webhook on already-failed order is rejected ─────────────────────

echo ""
echo "--- Step 12: Webhook on a failed order must not credit quota"
if [[ -n "$PEND_ORDER_NO" ]]; then
  SELF_BEFORE2=$(curl_get "/api/user/self")
  QUOTA_BEFORE2=$(echo "$SELF_BEFORE2" | jq -r '.data.quota // empty')

  FAIL_WEBHOOK_RESP=$(curl_post_form "/api/mnt/webhook" "order_no=$PEND_ORDER_NO")
  assert_ne "Webhook on failed order returns error (not 'success')" "$FAIL_WEBHOOK_RESP" "success"

  SELF_AFTER2=$(curl_get "/api/user/self")
  QUOTA_AFTER2=$(echo "$SELF_AFTER2" | jq -r '.data.quota // empty')
  assert_eq "Quota unchanged after failed-order callback" "$QUOTA_AFTER2" "$QUOTA_BEFORE2"
else
  echo "  ⏭ SKIP: no failed order available"
fi

# ── summary ──────────────────────────────────────────────────────────────────

echo ""
echo "=================================================="
echo "Results: $PASS passed, $FAIL failed"
echo "=================================================="

if [[ $FAIL -gt 0 ]]; then exit 1; fi
