#!/usr/bin/env bash
# HCP Terraform (app.terraform.io) workspace-lock helper for terraform-production.yml and
# terraform-staging.yml. One copy, so the two workflows cannot drift.
#
#   ci-tfc-workspace-lock.sh preflight   before terraform init: fail fast if HCP Terraform is
#                                        unreachable or the API answers with an error, validate the
#                                        workspace JSON, and unlock a stale lock.
#   ci-tfc-workspace-lock.sh cleanup     at job end (only after a successful preflight): unlock a
#                                        lock that is still held.
#
# Env: TF_TOKEN_app_terraform_io (required, never printed), TFC_ORG, TFC_WORKSPACE (required),
#      TFC_RUN_LABEL (e.g. "production"; used in the unlock reason),
#      TFC_API_BASE (default https://app.terraform.io/api/v2; tests point it elsewhere),
#      TFC_SETTLE_SECONDS (default 3; pause after a preflight unlock).
#
# Every request is bounded: 10 s to connect, 20 s in total, 2 retries (3 attempts) on any error.
# Before this (PR #212), a bare curl hung 135 s in preflight and again in cleanup while
# app.terraform.io was down (run 49391187542), and an HTTP error body left WS_ID=null and carried on.
set -euo pipefail

MODE="${1:-}"
case "$MODE" in
  preflight|cleanup) ;;
  *) echo "usage: $0 preflight|cleanup" >&2; exit 2 ;;
esac

: "${TFC_ORG:?TFC_ORG is required}"
: "${TFC_WORKSPACE:?TFC_WORKSPACE is required}"
if [ -z "${TF_TOKEN_app_terraform_io:-}" ]; then
  echo "::error title=HCP Terraform token missing::TF_TOKEN_app_terraform_io is not set."
  exit 1
fi

API_BASE="${TFC_API_BASE:-https://app.terraform.io/api/v2}"
RUN_LABEL="${TFC_RUN_LABEL:-$TFC_WORKSPACE}"
SETTLE_SECONDS="${TFC_SETTLE_SECONDS:-3}"

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT
# The bearer header goes through a 0600 file (curl -H @file), so the token is never in argv.
HEADER_FILE="$WORK_DIR/headers"
( umask 077; printf 'Authorization: Bearer %s\nContent-Type: application/vnd.api+json\n' "$TF_TOKEN_app_terraform_io" > "$HEADER_FILE" )
BODY_FILE="$WORK_DIR/body"

HTTP_STATUS=""
CURL_EXIT=0

# tfc_request METHOD URL [DATA]: sets HTTP_STATUS and CURL_EXIT, writes the body to BODY_FILE.
tfc_request() {
  local method="$1" url="$2" data="${3:-}"
  local args=(--silent --show-error --connect-timeout 10 --max-time 20 --retry 2 --retry-all-errors --retry-delay 2 --retry-max-time 60
    --fail-with-body -H "@$HEADER_FILE" -X "$method" -o "$BODY_FILE" -w '%{http_code}')
  if [ -n "$data" ]; then
    args+=(--data "$data")
  fi
  : > "$BODY_FILE"
  CURL_EXIT=0
  HTTP_STATUS="$(curl "${args[@]}" "$url")" || CURL_EXIT=$?
  HTTP_STATUS="${HTTP_STATUS:-000}"
}

# describe_failure WHAT [LEVEL]: prints one ::error:: (or ::warning::) line for a failed request.
describe_failure() {
  local what="$1" level="${2:-error}"
  if [ "$HTTP_STATUS" = "000" ]; then
    echo "::$level title=HCP Terraform unreachable::$what: no HTTP response from ${API_BASE%%/api/*} after 3 attempts (curl exit $CURL_EXIT). Check https://status.hashicorp.com/ and re-run once it is healthy."
  else
    local detail
    detail="$(jq -r '[.errors[]? | (.title // .status // empty)] | join("; ")' "$BODY_FILE" 2>/dev/null || true)"
    echo "::$level title=HCP Terraform API error::$what: HTTP $HTTP_STATUS (curl exit $CURL_EXIT)${detail:+: $detail}. Check the TF_TOKEN_APP_TERRAFORM_IO secret and that workspace $TFC_ORG/$TFC_WORKSPACE exists."
  fi
}

WS_ID=""
LOCKED=""

# read_workspace [LEVEL]: sets WS_ID and LOCKED; on failure prints one ::LEVEL:: line (default error).
read_workspace() {
  local level="${1:-error}"
  tfc_request GET "$API_BASE/organizations/$TFC_ORG/workspaces/$TFC_WORKSPACE"
  if [ "$CURL_EXIT" -ne 0 ]; then
    describe_failure "GET workspace $TFC_ORG/$TFC_WORKSPACE" "$level"
    return 1
  fi
  WS_ID="$(jq -r '.data.id // empty' "$BODY_FILE" 2>/dev/null || true)"
  LOCKED="$(jq -r '.data.attributes.locked | if . == null then "" else tostring end' "$BODY_FILE" 2>/dev/null || true)"
  if ! [[ "$WS_ID" =~ ^ws-[A-Za-z0-9]+$ ]]; then
    echo "::$level title=HCP Terraform API error::GET workspace $TFC_ORG/$TFC_WORKSPACE returned HTTP $HTTP_STATUS without a valid workspace id (.data.id is '${WS_ID:-null}')."
    return 1
  fi
  if [ "$LOCKED" != "true" ] && [ "$LOCKED" != "false" ]; then
    echo "::$level title=HCP Terraform API error::GET workspace $TFC_ORG/$TFC_WORKSPACE returned locked='${LOCKED:-null}', expected true or false."
    return 1
  fi
  echo "workspace_id=$WS_ID locked=$LOCKED"
}

# unlock_workspace REASON LEVEL: 0 unlocked; 1 the unlock call failed (caller reports it);
# 2 still locked by another user or run; 3 the re-read after a 409 failed (already reported at LEVEL).
unlock_workspace() {
  local reason="$1" level="$2"
  tfc_request POST "$API_BASE/workspaces/$WS_ID/actions/unlock" "{\"reason\":\"$reason\"}"
  if [ "$CURL_EXIT" -eq 0 ]; then
    return 0
  fi
  if [ "$HTTP_STATUS" != "409" ]; then
    return 1
  fi
  # HCP Terraform answers 409 for "already unlocked" (e.g. a retried POST whose first attempt
  # landed, --retry-all-errors) and for "locked by a different user" (another user or an active
  # run). Re-read once to tell them apart (PR #212 review).
  echo "Unlock answered HTTP 409; re-reading workspace $WS_ID to check its lock state."
  read_workspace "$level" || return 3
  if [ "$LOCKED" = "false" ]; then
    echo "Workspace $WS_ID is confirmed unlocked."
    return 0
  fi
  return 2
}

locked_by_other_message() {
  echo "::$1 title=HCP Terraform workspace locked::workspace $WS_ID is locked by another user or run (unlock answered 409)$2"
}

read_workspace || exit 1

if [ "$MODE" = "preflight" ]; then
  if [ "$LOCKED" = "true" ]; then
    echo "Stale lock detected, submitting unlock before terraform init"
    rc=0
    unlock_workspace "Auto-unlock stale lock before $RUN_LABEL workflow run" error || rc=$?
    case "$rc" in
      0) ;;
      1) describe_failure "POST unlock workspace $WS_ID"; exit 1 ;;
      2) locked_by_other_message error ". Wait for that run to finish or unlock it in HCP Terraform, then re-run."; exit 1 ;;
      *) exit 1 ;;
    esac
    sleep "$SETTLE_SECONDS"
  fi
  exit 0
fi

# cleanup
if [ "$LOCKED" = "true" ]; then
  echo "Workspace lock still present at job end, submitting cleanup unlock"
  rc=0
  unlock_workspace "Auto-unlock cleanup after $RUN_LABEL workflow run" warning || rc=$?
  # Best effort, as before (|| true): the next run's preflight unlocks a stale lock.
  case "$rc" in
    0) ;;
    1) describe_failure "POST cleanup unlock workspace $WS_ID" warning ;;
    2) locked_by_other_message warning "; leaving that lock alone." ;;
    *) ;;
  esac
else
  echo "Workspace already unlocked"
fi
