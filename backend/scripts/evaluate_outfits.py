"""고정 샘플로 추천 원본을 생성하거나 저장한 결과를 채점한다."""

import argparse
import hashlib
import json
from collections import Counter
from collections.abc import Sequence
from dataclasses import asdict
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, ValidationError, model_validator

from app.common.config import get_settings
from app.common.errors.exceptions import AppError
from app.outfits.bootstrap import build_gemini_client, build_ollama_client
from app.outfits.domain.quality import check_day
from app.outfits.infrastructure.prompts import PERSONALIZATION_VERSION, PROMPT_VERSION, build_messages
from app.outfits.infrastructure.recommenders import PersonalizationChatClient, StructuredChatClient
from app.outfits.infrastructure.schemas import GeneratedResponse, generated_response_schema
from scripts.outfit_quality_cases import CASES, EvaluationCase


Provider = Literal["ollama", "gemini"]
CHECKS = ("schema", "weather_facts", "clothing_preferences", "best_worst")
RUBRIC_VERSION = 1
SUITE_SHA256 = hashlib.sha256(
    json.dumps([asdict(case) for case in CASES], ensure_ascii=False, sort_keys=True, default=str).encode("utf-8"),
).hexdigest()


class CaseOutput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    raw_response: str | None = None
    error_code: str | None = None

    @model_validator(mode="after")
    def require_one_result(self) -> "CaseOutput":
        if (self.raw_response is None) == (self.error_code is None):
            raise ValueError("각 사례는 raw_response 또는 error_code 중 하나가 필요합니다.")
        return self


class EvaluationRun(BaseModel):
    model_config = ConfigDict(extra="forbid")

    suite_sha256: str
    provider: Provider
    model: str
    prompt_version: str
    personalization_version: str
    results: dict[str, CaseOutput]

    @model_validator(mode="after")
    def check_suite(self) -> "EvaluationRun":
        if self.suite_sha256 != SUITE_SHA256:
            raise ValueError("현재 고정 평가 샘플과 일치하지 않습니다.")
        if self.results.keys() != {case.id for case in CASES}:
            raise ValueError("고정 평가 사례의 결과를 모두 포함해야 합니다.")
        return self


def generate_run(provider: Provider, model: str, client: StructuredChatClient) -> EvaluationRun:
    results = {}
    for case in CASES:
        schema = generated_response_schema(tuple(day.date for day in case.weather))
        messages = build_messages(case.weather, schema)
        case_client = PersonalizationChatClient(client, case.preferences) if case.preferences is not None else client
        try:
            results[case.id] = CaseOutput(raw_response=case_client.chat(model, messages, schema))
        except AppError as error:
            results[case.id] = CaseOutput(error_code=error.error_code.value)
    return EvaluationRun(
        suite_sha256=SUITE_SHA256, provider=provider, model=model,
        prompt_version=PROMPT_VERSION, personalization_version=PERSONALIZATION_VERSION, results=results,
    )


def verdict(errors: Sequence[dict] = (), warnings: Sequence[dict] = ()) -> dict:
    status = "fail" if errors else "review" if warnings else "pass"
    return {"status": status, "issues": [*errors, *warnings]}


def score_case(case: EvaluationCase, output: CaseOutput) -> dict:
    checks = {name: {"status": "not_evaluated", "issues": []} for name in CHECKS}
    days: list[dict] = []
    report = {"id": case.id, "period": case.period, "mode": case.mode, "checks": checks, "days": days}
    if case.preferences is None:
        checks["clothing_preferences"]["status"] = "not_applicable"

    if output.raw_response is None:
        checks["schema"]["issues"] = [{"code": output.error_code, "message": "모델 응답을 받지 못했습니다."}]
        return report

    try:
        generated = GeneratedResponse.model_validate_json(output.raw_response, strict=True)
    except ValidationError as error:
        checks["schema"] = verdict(errors=[
            {"code": issue["type"], "location": list(issue["loc"]), "message": issue["msg"]}
            for issue in error.errors(include_input=False, include_url=False, include_context=False)
        ])
        return report

    actual_dates = tuple(day.date for day in generated.days)
    expected_dates = tuple(day.date for day in case.weather)
    if actual_dates != expected_dates:
        checks["schema"] = verdict(errors=[{
            "code": "forecast_dates",
            "message": "요청한 날짜와 개수, 순서가 일치해야 합니다.",
            "expected": [day.isoformat() for day in expected_dates],
            "actual": [day.isoformat() for day in actual_dates],
        }])
        return report
    checks["schema"] = verdict()

    preferences = asdict(case.preferences) if case.preferences is not None else None
    for day, weather in zip(generated.days, case.weather, strict=True):
        quality = check_day(day.model_dump(mode="json"), asdict(weather), preferences)
        weather_errors = [issue for issue in quality["errors"] if issue["code"] == "weather_logic"]
        preference_errors = [
            issue for issue in quality["errors"] if issue["code"] in {"clothing_preference", "avoid_items"}
        ]
        distinct_errors = [] if day.has_distinct_looks() else [
            {"code": "identical_looks", "message": "베스트와 워스트 의류 구성이 같습니다."},
        ]
        days.append({
            "date": day.date.isoformat(),
            "checks": {
                "weather_facts": verdict(weather_errors, [
                    issue for issue in quality["warnings"] if issue["code"] == "unsupported_weather"
                ]),
                "clothing_preferences": verdict(preference_errors) if preferences is not None else checks["clothing_preferences"],
                "best_worst": verdict(distinct_errors, [
                    issue for issue in quality["warnings"] if issue["code"] == "explanation_mismatch"
                ]),
            },
            "other_quality_issues": [
                issue for issue in quality["errors"]
                if issue["code"] not in {"weather_logic", "clothing_preference", "avoid_items"}
            ],
        })

    for name in CHECKS[1:]:
        statuses = {day["checks"][name]["status"] for day in days}
        checks[name] = next(
            {"status": status, "issues": []}
            for status in ("fail", "review", "not_applicable", "pass") if status in statuses
        )
    return report


def score_run(run: EvaluationRun) -> dict:
    cases = [score_case(case, run.results[case.id]) for case in CASES]
    summary = {}
    for name in CHECKS:
        counts = Counter(case["checks"][name]["status"] for case in cases)
        applicable = len(cases) - counts["not_applicable"]
        summary[name] = {
            "applicable": applicable,
            "passed": counts["pass"],
            "failed": counts["fail"],
            "needs_review": counts["review"],
            "not_evaluated": counts["not_evaluated"],
            "not_applicable": counts["not_applicable"],
            "pass_rate_percent": round(100 * counts["pass"] / applicable, 2) if applicable else None,
        }
    return {
        "rubric_version": RUBRIC_VERSION,
        "run": run.model_dump(exclude={"results"}),
        "summary": summary,
        "cases": cases,
    }


def compare_runs(baseline: EvaluationRun, candidate: EvaluationRun) -> dict:
    before, after = score_run(baseline), score_run(candidate)
    changes = {}
    for name in CHECKS:
        start = before["summary"][name]["pass_rate_percent"]
        end = after["summary"][name]["pass_rate_percent"]
        changes[name] = round(end - start, 2) if start is not None and end is not None else None
    return {"baseline": before, "candidate": after, "pass_rate_change_points": changes}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    generate = commands.add_parser("generate", help="지정한 모델에서 합성 샘플의 원본 응답을 생성합니다.")
    generate.add_argument("--provider", choices=("ollama", "gemini"), required=True)
    generate.add_argument("--output", type=Path, required=True)
    score = commands.add_parser("score", help="저장한 결과를 채점하고 선택적으로 기준 결과와 비교합니다.")
    score.add_argument("--input", type=Path, required=True)
    score.add_argument("--baseline", type=Path)
    score.add_argument("--output", type=Path)
    args = parser.parse_args()

    try:
        if args.output and args.output.exists():
            parser.error(f"출력 파일이 이미 있습니다: {args.output}")
        if args.command == "generate":
            settings = get_settings()
            model = settings.llm_model if args.provider == "ollama" else settings.gemini_model
            if not model.strip():
                parser.error("선택한 제공사의 모델명을 설정해 주세요.")
            client = build_ollama_client(settings) if args.provider == "ollama" else build_gemini_client(settings)
            result = generate_run(args.provider, model.strip(), client).model_dump()
        else:
            run = EvaluationRun.model_validate_json(args.input.read_text(encoding="utf-8-sig"))
            if args.baseline:
                baseline = EvaluationRun.model_validate_json(args.baseline.read_text(encoding="utf-8-sig"))
                result = compare_runs(baseline, run)
            else:
                result = score_run(run)
        rendered = json.dumps(result, ensure_ascii=False, indent=2)
        if args.output:
            with args.output.open("x", encoding="utf-8") as destination:
                destination.write(rendered + "\n")
        else:
            print(rendered)
    except ValidationError as error:
        parser.error(error.json(include_input=False, include_url=False, include_context=False))
    except (AppError, OSError, UnicodeError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
