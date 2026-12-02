import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from pydantic import ValidationError

from app.outfits.application.exceptions import OutfitCloudRateLimitError
from scripts import evaluate_outfits as evaluation
from scripts.outfit_quality_cases import CASES
from tests.test_outfits import generated_content


def raw_for(case):
    return generated_content([weather.date.isoformat() for weather in case.weather])


def fixture_run(**outputs):
    return evaluation.EvaluationRun(
        suite_sha256=evaluation.SUITE_SHA256,
        provider="ollama",
        model="synthetic-fixture",
        prompt_version="test",
        personalization_version="test",
        results={
            case.id: outputs.get(case.id) or evaluation.CaseOutput(raw_response=raw_for(case))
            for case in CASES
        },
    )


class OutfitQualityEvaluationTests(unittest.TestCase):
    def test_generation_passes_fixed_weather_and_personal_preferences_to_the_client(self):
        client = Mock()

        def answer(model, messages, schema):
            payload = json.loads(messages[1]["content"])
            dates = [day["date"] for day in payload["weather_days"]]
            self.assertEqual(schema["properties"]["days"]["minItems"], len(dates))
            self.assertEqual(schema["$defs"]["GeneratedDay"]["properties"]["date"]["enum"], dates)
            if len(dates) == 7 and payload.get("preferences"):
                raise OutfitCloudRateLimitError()
            return generated_content(dates)

        client.chat.side_effect = answer
        run = evaluation.generate_run("gemini", "test-gemini", client)
        self.assertEqual(client.chat.call_count, 4)
        for case, call in zip(CASES, client.chat.call_args_list, strict=True):
            payload = json.loads(call.args[1][1]["content"])
            self.assertEqual("preferences" in payload, case.preferences is not None)
            if case.preferences is not None:
                self.assertEqual(payload["preferences"]["avoid_items"], [item.value for item in case.preferences.avoid_items])
        self.assertEqual(run.results[CASES[-1].id].error_code, "OUTFIT_CLOUD_RATE_LIMITED")
        report = evaluation.score_run(run)
        self.assertEqual(report["summary"]["weather_facts"]["not_evaluated"], 1)
        self.assertEqual(report["summary"]["weather_facts"]["pass_rate_percent"], 75.0)

    def test_weather_preference_and_identical_look_failures_have_independent_codes(self):
        case = CASES[1]
        raw = json.loads(raw_for(case))
        day = raw["days"][0]
        day["best"]["shoes"] = "남성용 샌들"
        day["best"]["accessories"] = ["우산", "모자"]
        day["worst"] = {**day["best"], "accessories": ["모자", "우산"]}
        day["reasons"] = ["우산이 필요하지 않습니다."]
        report = evaluation.score_case(case, evaluation.CaseOutput(raw_response=json.dumps(raw)))
        self.assertEqual(report["checks"]["schema"]["status"], "pass")
        day_checks = report["days"][0]["checks"]
        for name, code in (
            ("weather_facts", "weather_logic"),
            ("clothing_preferences", "avoid_items"),
            ("best_worst", "identical_looks"),
        ):
            self.assertEqual(report["checks"][name]["status"], "fail")
            self.assertIn(code, [issue["code"] for issue in day_checks[name]["issues"]])

    def test_weekly_facts_flag_the_date_that_needs_review_and_common_has_no_preferences(self):
        case = CASES[2]
        raw = json.loads(raw_for(case))
        raw["days"][2]["reasons"] = ["습도가 높아 얇은 셔츠를 고릅니다."]
        report = evaluation.score_case(case, evaluation.CaseOutput(raw_response=json.dumps(raw)))
        self.assertEqual(report["checks"]["weather_facts"]["status"], "review")
        self.assertEqual(report["checks"]["clothing_preferences"]["status"], "not_applicable")
        self.assertEqual(report["days"][2]["date"], case.weather[2].date.isoformat())
        self.assertEqual(report["days"][2]["checks"]["weather_facts"]["issues"][0]["code"], "unsupported_weather")

    def test_wrong_weekly_order_and_invalid_json_are_counted_without_scoring_contents(self):
        case = CASES[3]
        raw = json.loads(raw_for(case))
        raw["days"].reverse()
        candidate = fixture_run(**{
            case.id: evaluation.CaseOutput(raw_response=json.dumps(raw)),
            CASES[0].id: evaluation.CaseOutput(raw_response="invalid JSON"),
        })
        comparison = evaluation.compare_runs(fixture_run(), candidate)
        self.assertEqual(comparison["pass_rate_change_points"]["schema"], -50.0)
        self.assertEqual(comparison["candidate"]["summary"]["clothing_preferences"]["not_evaluated"], 1)
        self.assertEqual(comparison["candidate"]["summary"]["clothing_preferences"]["applicable"], 2)
        failed = comparison["candidate"]["cases"][-1]
        self.assertEqual(failed["checks"]["schema"]["issues"][0]["code"], "forecast_dates")
        self.assertEqual(failed["days"], [])

    def test_score_command_uses_saved_runs_without_provider_or_application_settings(self):
        baseline = fixture_run()
        with TemporaryDirectory() as directory:
            root = Path(directory)
            input_file = root / "input.json"
            result_file = root / "report.json"
            input_file.write_text(baseline.model_dump_json(), encoding="utf-8")
            with patch("sys.argv", [
                "evaluate_outfits", "score", "--input", str(input_file),
                "--baseline", str(input_file), "--output", str(result_file),
            ]), patch.object(evaluation, "get_settings") as settings:
                evaluation.main()
                settings.assert_not_called()
            report = json.loads(result_file.read_text(encoding="utf-8"))
        self.assertTrue(all(change == 0 for change in report["pass_rate_change_points"].values()))
        self.assertNotIn("raw_response", json.dumps(report))

    def test_runs_with_changed_samples_or_missing_case_are_rejected(self):
        run = fixture_run().model_dump()
        with self.assertRaises(ValidationError):
            evaluation.EvaluationRun.model_validate({**run, "suite_sha256": "old-suite"})
        run["results"].pop(CASES[-1].id)
        with self.assertRaises(ValidationError):
            evaluation.EvaluationRun.model_validate(run)
