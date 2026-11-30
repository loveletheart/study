"""현재 설정의 당일 주간 배치에서 실패한 항목을 재실행한다."""

import argparse
import json
import logging

from app.outfits.bootstrap import get_weekly_outfit_batch


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--limit", type=int, help="이번 실행에서 다시 처리할 최대 실패 대상 수")
    args = parser.parse_args()
    if args.limit is not None and not 1 <= args.limit <= 2**63 - 1:
        parser.error("--limit must be a positive SQLite integer")

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")
    result = get_weekly_outfit_batch().retry_failed(limit=args.limit)
    print(json.dumps(result, ensure_ascii=False))
    status = result["status"]
    if status in {"completed", "already_run", "no_failed_targets"}:
        return 0
    if args.limit is not None and status == "partial_failure" and result["failed"] == 0:
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
