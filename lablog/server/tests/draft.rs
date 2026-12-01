//! 기획안 5장의 예시 시나리오로 초안 생성기를 검증한다.

use lablog_server::draft::*;
use lablog_server::models::*;

fn ev(id: &str, kind: EventKind, time: &str, text: Option<&str>, origin: TextOrigin) -> Event {
    Event {
        id: id.into(),
        experiment_id: Some("exp".into()),
        kind,
        text: text.map(Into::into),
        text_origin: origin,
        measurement: None,
        form_field_key: None,
        captured_at: format!("2026-11-24T{time}:00+09:00"),
        received_at: format!("2026-11-24T{time}:05+09:00"),
        author: "연구자".into(),
        file: None,
        retracted_at: None,
        retract_reason: None,
    }
}

fn experiment(purpose: Option<&str>) -> Experiment {
    Experiment {
        id: "exp".into(),
        title: "핵산 추출".into(),
        purpose: purpose.map(Into::into),
        specimen_id: None,
        disease_id: None,
        test_method_id: None,
        workflow_version: None,
        reagent_lot_id: None,
        equipment_id: None,
        status: "active".into(),
        started_at: "2026-11-24T09:00:00+09:00".into(),
        created_at: "2026-11-24T09:00:00+09:00".into(),
        created_by: "연구자".into(),
    }
}

fn plan_example() -> Vec<Event> {
    vec![
        ev("e1", EventKind::Photo, "09:10", Some("시약명 및 Lot 번호 촬영"), TextOrigin::Typed),
        ev("e2", EventKind::Voice, "10:20", Some("오늘 12개 샘플 진행했고 3번 샘플은 양이 좀 적었어."), TextOrigin::Stt),
        ev("e3", EventKind::Photo, "11:30", Some("측정값 3.2 ng/µL"), TextOrigin::Ocr),
        ev("e4", EventKind::Memo, "14:00", Some("3번은 내일 다시 확인"), TextOrigin::Typed),
    ]
}

fn section<'a>(c: &'a NotebookContent, key: &str) -> &'a Section {
    c.sections.iter().find(|s| s.key == key).unwrap_or_else(|| panic!("섹션 {key} 없음: {c:#?}"))
}

#[test]
fn plan_scenario_produces_expected_draft() {
    let c = RuleBasedInterpreter::default().draft(&experiment(Some("검체 핵산 추출 및 정량")), &plan_example(), None);

    let subj = section(&c, "subjects");
    assert_eq!(subj.sentences[0].text, "총 12개 검체를 대상으로 실험을 진행함.");
    assert_eq!(subj.sentences[0].sources, vec!["e2"]);

    let anomalies = section(&c, "anomalies");
    assert_eq!(anomalies.sentences.len(), 1);
    assert_eq!(anomalies.sentences[0].text, "3번 샘플은 양이 좀 적었음.");

    let follow = section(&c, "followups");
    assert_eq!(follow.sentences[0].text, "3번은 내일(11/25) 다시 확인.");
    assert_eq!(follow.sentences[0].sources, vec!["e4"]);

    assert_eq!(c.measurements.len(), 1);
    let m = &c.measurements[0];
    assert_eq!((m.value.as_str(), m.unit.as_str(), m.sample.as_deref()), ("3.2", "ng/µL", None));
    assert_eq!(m.origin, "ocr");

    let q: Vec<&str> = c.questions.iter().map(|q| q.text.as_str()).collect();
    assert!(q.contains(&"3.2 ng/µL는 어느 검체의 측정값인가요? (11:30 기록)"), "{q:#?}");
    assert!(q.contains(&"검체 3번의 확보량(부피·농도)을 별도로 기록하셨나요?"), "{q:#?}");
    assert!(q.iter().any(|t| t.contains("자동 인식")), "{q:#?}");
}

#[test]
fn every_ai_sentence_has_a_source_and_validates() {
    let events = plan_example();
    let c = RuleBasedInterpreter::default().draft(&experiment(Some("목적")), &events, None);
    for s in c.sections.iter().flat_map(|s| &s.sentences) {
        if s.origin == "ai" {
            assert!(!s.sources.is_empty(), "근거 없는 AI 문장: {}", s.text);
        }
    }
    validate_sources(&c, &events).unwrap();
}

#[test]
fn validate_rejects_foreign_or_missing_sources() {
    let events = plan_example();
    let mut c = RuleBasedInterpreter::default().draft(&experiment(Some("목적")), &events, None);
    c.sections[0].sentences.push(Sentence { text: "지어낸 문장".into(), sources: vec![], origin: "ai".into() });
    assert!(validate_sources(&c, &events).is_err());
    c.sections[0].sentences.pop();
    c.sections[0].sentences.push(Sentence { text: "다른 실험".into(), sources: vec!["zzz".into()], origin: "researcher".into() });
    assert!(validate_sources(&c, &events).is_err());
}

#[test]
fn missing_purpose_and_undescribed_photo_become_questions() {
    let events = vec![ev("p", EventKind::Photo, "09:00", None, TextOrigin::Typed)];
    let c = RuleBasedInterpreter::default().draft(&experiment(None), &events, None);
    let q: Vec<&str> = c.questions.iter().map(|q| q.text.as_str()).collect();
    assert!(q.iter().any(|t| t.contains("검사 목적")));
    assert!(q.iter().any(|t| t.starts_with("09:00 사진의 내용")));
}

#[test]
fn retracted_events_are_excluded() {
    let mut events = plan_example();
    events[1].retracted_at = Some("2026-11-24T15:00:00Z".into());
    let c = RuleBasedInterpreter::default().draft(&experiment(Some("목적")), &events, None);
    assert!(c.sections.iter().all(|s| s.key != "subjects"));
    assert!(c.sections.iter().flat_map(|s| &s.sentences).all(|s| !s.sources.contains(&"e2".to_string())));
}

#[test]
fn structured_measurement_events_and_sample_attribution() {
    let mut m = ev("m1", EventKind::Measurement, "12:00", None, TextOrigin::Typed);
    m.measurement = Some(Measurement { value: Some(15.4), unit: Some("ng/µL".into()), sample: Some("5".into()), instrument: Some("Qubit".into()) });
    let memo = ev("m2", EventKind::Memo, "12:05", Some("검체 7 4.1 ng/ul, 8번은 2.2 ng/uL"), TextOrigin::Typed);
    let c = RuleBasedInterpreter::default().draft(&experiment(Some("목적")), &[m, memo], None);
    let rows: Vec<(String, String, Option<String>)> =
        c.measurements.iter().map(|r| (r.value.clone(), r.unit.clone(), r.sample.clone())).collect();
    assert_eq!(rows, vec![
        ("15.4".into(), "ng/µL".into(), Some("5".into())),
        ("4.1".into(), "ng/µL".into(), Some("7".into())),
        ("2.2".into(), "ng/µL".into(), Some("8".into())),
    ]);
    assert!(c.questions.iter().all(|q| !q.text.contains("어느 검체")));
}

#[test]
fn repetition_count_is_not_a_sample_reference() {
    assert!(sample_refs("2번 원심분리함").is_empty());
    assert!(sample_refs("3번 반복 측정").is_empty());
    assert_eq!(sample_refs("3번은 양이 적음")[0].id, "3");
    assert_eq!(sample_refs("검체 #04 확인")[0].id, "4");
}

#[test]
fn conditions_are_not_measurements() {
    assert!(find_measurements("95°C에서 5분 가열, 12000 rpm 원심분리").is_empty());
    assert_eq!(find_measurements("Ct 값 28 Ct, 단편 350 bp").len(), 2);
}

#[test]
fn clause_normalization_keeps_meaning() {
    assert_eq!(split_clauses("오늘 12개 샘플 진행했고 3번 샘플은 양이 좀 적었어."), vec!["오늘 12개 샘플 진행함", "3번 샘플은 양이 좀 적었음"]);
    // 현재·미래형은 바꾸지 않는다(완료로 오해되지 않도록)
    assert_eq!(normalize_clause("내일 다시 확인해"), "내일 다시 확인해");
    assert_eq!(normalize_clause("버퍼 교체됐어"), "버퍼 교체됨");
}
