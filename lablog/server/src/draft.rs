//! 실험일지 초안 생성기.
//!
//! 원칙:
//! - 기록되지 않은 사실을 만들어내지 않는다. 모든 문장은 근거 이벤트 ID를 가진다.
//! - 정보가 부족하면 추측하지 않고 연구자에게 질문한다.
//! - 문체만 정리하고(구어체 → 기록체) 내용은 바꾸지 않는다.
//!
//! 현재는 규칙 기반(`RuleBasedInterpreter`)이며, 2단계에서 로컬 LLM(llama.cpp/Ollama)
//! 구현체를 같은 `Interpreter` 트레이트로 추가한다. LLM 결과도 동일한 근거 검증을 거친다.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::LazyLock;

use chrono::{DateTime, Duration, FixedOffset};
use regex::Regex;

use crate::models::*;

pub trait Interpreter: Send + Sync {
    fn name(&self) -> &'static str;
    fn draft(&self, experiment: &Experiment, events: &[Event], context: Option<&WorkflowContext>) -> NotebookContent;
}

pub struct RuleBasedInterpreter {
    pub tz: FixedOffset,
}

impl Default for RuleBasedInterpreter {
    fn default() -> Self {
        Self { tz: FixedOffset::east_opt(9 * 3600).unwrap() }
    }
}

// ───────────────────────── 패턴 ─────────────────────────

static CLAUSE_SPLIT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[.!?。\n]+").unwrap());
/// "진행했고 3번…" 처럼 과거형 연결어미로 이어진 절을 나눈다.
static CONNECTIVE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(했|었|았|였)고\s+").unwrap());

static SAMPLE_COUNT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(\d+)\s*(?:개|건)\s*(?:의\s*)?(?:샘플|검체|시료)|(?:샘플|검체|시료)\s*(\d+)\s*(?:개|건)").unwrap()
});

/// 검체 참조. "N번"은 '반복 횟수'와 구분하기 위해 뒤에 검체 명사나 조사가 올 때만 인정한다.
static SAMPLE_REF: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?:샘플|검체|시료|sample)\s*#?\s*(\d+)|(\d+)\s*번\s*(?:샘플|검체|시료|튜브|웰|은|는|이|가|의|을|를|도|만)|#(\d+)\b|\bS-?(\d+)\b",
    )
    .unwrap()
});

/// 분석 측정값 단위(농도·수율·길이 등). 온도·시간 같은 실험 조건 단위는 제외한다.
static MEASUREMENT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(\d+(?:\.\d+)?)\s*(ng/(?:µ|μ|u)l|pg/(?:µ|μ|u)l|(?:µ|μ|u)g/ml|ng/ml|mg/ml|(?:µ|μ|u)g/(?:µ|μ|u)l|nm(?:ol)?|pm|(?:µ|μ|u)m|ng|(?:µ|μ|u)g|bp|kb|ct|rin)(?:$|[^A-Za-z/])",
    )
    .unwrap()
});

const ANOMALY_WORDS: &[&str] = &[
    "적었", "적음", "적다", "부족", "낮았", "낮음", "높았", "높음", "오류", "에러", "실패", "이상", "오염",
    "문제", "특이", "다름", "달랐", "변경", "누락", "깨짐", "흘림", "버블", "기포", "침전", "탁함", "주의",
];
const FOLLOWUP_WORDS: &[&str] = &[
    "내일", "다음", "다시", "재확인", "재측정", "재실험", "확인 필요", "확인할", "추가 확인", "예정", "해야",
];
const QUANTITY_WORDS: &[&str] = &["양", "부피", "농도", "수율"];

// ───────────────────────── 문장 처리 유틸 ─────────────────────────

/// 구어체 과거형 어미를 기록체로 정리한다. 의미가 바뀔 수 있는 현재·미래형은 손대지 않는다.
pub fn normalize_clause(s: &str) -> String {
    static ENDINGS: LazyLock<Vec<(Regex, &'static str)>> = LazyLock::new(|| {
        [
            (r"했(?:어요|어|다|음)?$", "함"),
            (r"었(?:어요|어|다)?$", "었음"),
            (r"았(?:어요|어|다)?$", "았음"),
            (r"였(?:어요|어|다)?$", "였음"),
            (r"됐(?:어요|어|다)?$", "됨"),
            (r"(\S)이야$", "${1}임"),
        ]
        .into_iter()
        .map(|(p, r)| (Regex::new(p).unwrap(), r))
        .collect()
    });
    let mut out = s.trim().trim_end_matches([',', ';', '~']).trim().to_string();
    for (re, rep) in ENDINGS.iter() {
        if re.is_match(&out) {
            out = re.replace(&out, *rep).into_owned();
            break;
        }
    }
    out
}

pub fn split_clauses(text: &str) -> Vec<String> {
    // 소수점(3.2)이 문장 구분자로 잘리지 않도록 보호한 뒤 분해하고 복원한다.
    static DECIMAL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(\d)\.(\d)").unwrap());
    let protected = DECIMAL.replace_all(text, "$1\u{1f}$2");
    CLAUSE_SPLIT
        .split(&protected)
        .flat_map(|sentence| {
            let marked = CONNECTIVE.replace_all(sentence, "$1\u{1e}");
            marked.split('\u{1e}').map(str::to_string).collect::<Vec<_>>()
        })
        .map(|c| normalize_clause(&c.replace('\u{1f}', ".")))
        .filter(|c| !c.is_empty())
        .collect()
}

#[derive(Debug, Clone, PartialEq)]
pub struct SampleRef {
    pub id: String,
    pub pos: usize,
}

pub fn sample_refs(clause: &str) -> Vec<SampleRef> {
    SAMPLE_REF
        .captures_iter(clause)
        .filter_map(|c| {
            let m = (1..=4).find_map(|i| c.get(i))?;
            let trimmed = m.as_str().trim_start_matches('0');
            let id = if trimmed.is_empty() { "0" } else { trimmed };
            Some(SampleRef { id: id.to_string(), pos: c.get(0).unwrap().start() })
        })
        .collect()
}

#[derive(Debug, Clone, PartialEq)]
pub struct FoundMeasurement {
    pub value: String,
    pub unit: String,
    pub sample: Option<String>,
}

fn canonical_unit(u: &str) -> String {
    let lower = u.to_lowercase().replace(['μ', 'u'], "µ");
    match lower.as_str() {
        "ng/µl" => "ng/µL".into(),
        "pg/µl" => "pg/µL".into(),
        "µg/ml" => "µg/mL".into(),
        "ng/ml" => "ng/mL".into(),
        "mg/ml" => "mg/mL".into(),
        "µg/µl" => "µg/µL".into(),
        "nm" | "nmol" => "nM".into(),
        "pm" => "pM".into(),
        "µm" => "µM".into(),
        "ct" => "Ct".into(),
        "rin" => "RIN".into(),
        other => other.into(),
    }
}

pub fn find_measurements(clause: &str) -> Vec<FoundMeasurement> {
    let refs = sample_refs(clause);
    MEASUREMENT
        .captures_iter(clause)
        .map(|c| {
            let pos = c.get(0).unwrap().start();
            // 가장 가까운 앞쪽 검체 참조, 없으면 절 안의 유일한 검체 참조를 사용
            let sample = refs
                .iter()
                .filter(|r| r.pos < pos)
                .max_by_key(|r| r.pos)
                .or(if refs.len() == 1 { refs.first() } else { None })
                .map(|r| r.id.clone());
            FoundMeasurement { value: c[1].to_string(), unit: canonical_unit(&c[2]), sample }
        })
        .collect()
}

fn contains_any(s: &str, words: &[&str]) -> bool {
    words.iter().any(|w| s.contains(w))
}

// ───────────────────────── 초안 생성 ─────────────────────────

struct Clause<'a> {
    ev: &'a Event,
    text: String,
}

impl RuleBasedInterpreter {
    fn local(&self, ts: &str) -> Option<DateTime<FixedOffset>> {
        DateTime::parse_from_rfc3339(ts).ok().map(|t| t.with_timezone(&self.tz))
    }

    fn hhmm(&self, ts: &str) -> String {
        self.local(ts).map(|t| t.format("%H:%M").to_string()).unwrap_or_else(|| "--:--".into())
    }

    /// "내일", "모레" 같은 상대 날짜에 기록 시점 기준의 실제 날짜를 덧붙인다.
    fn annotate_relative_dates(&self, text: &str, captured_at: &str) -> String {
        let Some(base) = self.local(captured_at) else { return text.to_string() };
        let mut out = text.to_string();
        for (word, days) in [("모레", 2), ("내일", 1)] {
            if out.contains(word) && !out.contains(&format!("{word}(")) {
                let d = base + Duration::days(days);
                out = out.replacen(word, &format!("{word}({})", d.format("%-m/%-d")), 1);
            }
        }
        out
    }
}

impl Interpreter for RuleBasedInterpreter {
    fn name(&self) -> &'static str {
        "rule-based-ko-v1"
    }

    fn draft(&self, exp: &Experiment, events: &[Event], context: Option<&WorkflowContext>) -> NotebookContent {
        let mut evs: Vec<&Event> = events.iter().filter(|e| e.retracted_at.is_none()).collect();
        evs.sort_by_key(|e| (DateTime::parse_from_rfc3339(&e.captured_at).ok(), e.received_at.clone()));
        let all_ids: Vec<String> = evs.iter().map(|e| e.id.clone()).collect();

        let ai = |text: String, sources: Vec<String>| Sentence { text, sources, origin: "ai".into() };
        let researcher = |text: String| Sentence { text, sources: vec![], origin: "researcher".into() };
        let mut questions: Vec<(String, Vec<String>)> = Vec::new();

        // 1) 텍스트를 절 단위로 분해
        let mut clauses: Vec<Clause> = Vec::new();
        for ev in &evs {
            if let Some(t) = ev.text.as_deref() {
                for c in split_clauses(t) {
                    clauses.push(Clause { ev, text: c });
                }
            }
        }

        // ── 검사 개요 (Dynamic Workflow Engine이 연결한 감염병/검사방법/SOP/시약)
        let mut overview = Vec::new();
        overview.push(researcher(format!("검사명: {}", exp.title)));
        match exp.purpose.as_deref().filter(|p| !p.trim().is_empty()) {
            Some(p) => overview.push(researcher(format!("검사 목적: {}", p.trim()))),
            None => questions.push(("검사 목적이 기록되지 않았습니다. 목적을 입력해 주세요.".into(), vec![])),
        }
        if let Some(ctx) = context {
            if let Some(d) = &ctx.disease_name {
                overview.push(researcher(format!("대상 감염병: {d}")));
            }
            if let Some(m) = &ctx.test_method_name {
                overview.push(researcher(format!("적용 검사방법: {m}")));
            }
            if let (Some(title), rev) = (&ctx.sop_title, ctx.sop_revision.as_deref()) {
                overview.push(researcher(format!("적용 SOP: {title}{}", rev.map(|r| format!(" (개정 {r})")).unwrap_or_default())));
            }
            if let Some(product) = &ctx.reagent_product_name {
                let lot = ctx.reagent_lot_no.as_deref().unwrap_or("미지정");
                let expiry = ctx.reagent_lot_expiry.as_deref().map(|e| format!(", 유효기간 {e}")).unwrap_or_default();
                overview.push(researcher(format!("사용 시약: {product} (Lot {lot}{expiry})")));
            }
            if let Some(eq) = &ctx.equipment_name {
                overview.push(researcher(format!("사용 장비: {eq}")));
            }
        } else {
            questions.push(("감염병·검사방법이 연결되지 않은 검사입니다. 검사 등록 정보를 확인해 주세요.".into(), vec![]));
        }
        if let (Some(first), Some(last)) = (evs.first(), evs.last()) {
            let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
            for e in &evs {
                *counts.entry(e.kind.label()).or_default() += 1;
            }
            let breakdown = counts.iter().map(|(k, v)| format!("{k} {v}")).collect::<Vec<_>>().join(", ");
            overview.push(ai(
                format!(
                    "기록 시간 {} ~ {}, 총 {}건의 원본 기록({breakdown})을 바탕으로 작성함.",
                    self.hhmm(&first.captured_at), self.hhmm(&last.captured_at), evs.len()
                ),
                all_ids.clone(),
            ));
        } else {
            questions.push(("이 실험에는 아직 원본 기록이 없습니다.".into(), vec![]));
        }

        // ── 실험 대상 (검체 수)
        let mut subjects = Vec::new();
        let mut counts_seen: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for c in &clauses {
            for cap in SAMPLE_COUNT.captures_iter(&c.text) {
                let n = cap.get(1).or(cap.get(2)).unwrap().as_str().to_string();
                counts_seen.entry(n).or_default().push(c.ev.id.clone());
            }
        }
        for (n, srcs) in &counts_seen {
            subjects.push(ai(format!("총 {n}개 검체를 대상으로 실험을 진행함."), dedup(srcs.clone())));
        }
        if counts_seen.len() > 1 {
            let ns = counts_seen.keys().map(|n| format!("{n}개")).collect::<Vec<_>>().join(", ");
            questions.push((
                format!("검체 수가 기록마다 다릅니다({ns}). 실제 진행한 검체 수를 확인해 주세요."),
                counts_seen.values().flatten().cloned().collect(),
            ));
        }

        // ── 측정 결과
        let mut rows: Vec<MeasurementRow> = Vec::new();
        for ev in &evs {
            if let Some(m) = &ev.measurement {
                if let Some(v) = m.value {
                    rows.push(MeasurementRow {
                        value: fmt_num(v),
                        unit: m.unit.clone().unwrap_or_default(),
                        sample: m.sample.clone().filter(|s| !s.trim().is_empty()),
                        time: self.hhmm(&ev.captured_at),
                        source: ev.id.clone(),
                        origin: "structured".into(),
                    });
                }
            }
        }
        for c in &clauses {
            for m in find_measurements(&c.text) {
                rows.push(MeasurementRow {
                    value: m.value,
                    unit: m.unit,
                    sample: m.sample,
                    time: self.hhmm(&c.ev.captured_at),
                    source: c.ev.id.clone(),
                    origin: c.ev.text_origin.as_str().into(),
                });
            }
        }
        let mut results = Vec::new();
        for r in &rows {
            let via = match r.origin.as_str() {
                "ocr" => " (OCR 인식값, 원본 사진과 대조 필요)",
                "stt" => " (음성 인식값, 원본 음성과 대조 필요)",
                _ => "",
            };
            match &r.sample {
                Some(s) => results.push(ai(format!("검체 {s}번: {} {} ({}){via}.", r.value, r.unit, r.time), vec![r.source.clone()])),
                None => {
                    results.push(ai(
                        format!("{} {} 측정값이 기록됨({}). 해당 측정값의 검체번호는 확인이 필요함{via}.", r.value, r.unit, r.time),
                        vec![r.source.clone()],
                    ));
                    questions.push((format!("{} {}는 어느 검체의 측정값인가요? ({} 기록)", r.value, r.unit, r.time), vec![r.source.clone()]));
                }
            }
        }
        let measured_samples: BTreeSet<String> = rows.iter().filter_map(|r| r.sample.clone()).collect();

        // ── 특이사항 / 후속 조치
        let mut anomalies = Vec::new();
        let mut followups = Vec::new();
        for c in &clauses {
            if contains_any(&c.text, ANOMALY_WORDS) && !contains_any(&c.text, FOLLOWUP_WORDS) {
                anomalies.push(ai(format!("{}.", c.text), vec![c.ev.id.clone()]));
                if contains_any(&c.text, QUANTITY_WORDS) {
                    for r in sample_refs(&c.text) {
                        if !measured_samples.contains(&r.id) {
                            questions.push((format!("검체 {}번의 확보량(부피·농도)을 별도로 기록하셨나요?", r.id), vec![c.ev.id.clone()]));
                        }
                    }
                }
            } else if contains_any(&c.text, FOLLOWUP_WORDS) {
                let t = self.annotate_relative_dates(&c.text, &c.ev.captured_at);
                followups.push(ai(format!("{t}."), vec![c.ev.id.clone()]));
            }
        }

        // ── 실험 경과 (시간순 원본 요약)
        let mut progress = Vec::new();
        for ev in &evs {
            let time = self.hhmm(&ev.captured_at);
            let label = ev.kind.label();
            let body = match (&ev.text, &ev.measurement) {
                (Some(t), _) if !t.trim().is_empty() => {
                    let joined = split_clauses(t).join(", ");
                    match ev.text_origin {
                        TextOrigin::Stt => format!("{joined} (음성 인식, 검토 필요)"),
                        TextOrigin::Ocr => format!("{joined} (OCR, 검토 필요)"),
                        TextOrigin::Typed => joined,
                    }
                }
                (_, Some(m)) => format!(
                    "{}{} {}{}",
                    m.instrument.as_deref().map(|i| format!("{i} ")).unwrap_or_default(),
                    m.value.map(fmt_num).unwrap_or_else(|| "?".into()),
                    m.unit.clone().unwrap_or_default(),
                    m.sample.as_deref().map(|s| format!(" (검체 {s})")).unwrap_or_default()
                ),
                _ => {
                    if matches!(ev.kind, EventKind::Photo | EventKind::Voice | EventKind::File) {
                        questions.push((format!("{time} {label}의 내용을 한 줄로 설명해 주세요(예: 시약명·Lot, 장비 화면)."), vec![ev.id.clone()]));
                    }
                    "내용 설명 없음".into()
                }
            };
            progress.push(ai(format!("{time} [{label}] {body}"), vec![ev.id.clone()]));
        }
        if evs.iter().any(|e| e.text_origin != TextOrigin::Typed) {
            questions.push((
                "자동 인식(음성·OCR)된 내용이 포함되어 있습니다. 원본과 대조해 주세요.".into(),
                evs.iter().filter(|e| e.text_origin != TextOrigin::Typed).map(|e| e.id.clone()).collect(),
            ));
        }

        let mut sections = vec![Section { key: "overview".into(), heading: "실험 개요".into(), sentences: overview }];
        let mut push = |key: &str, heading: &str, sentences: Vec<Sentence>| {
            if !sentences.is_empty() {
                sections.push(Section { key: key.into(), heading: heading.into(), sentences });
            }
        };
        push("subjects", "실험 대상", subjects);
        push("progress", "실험 경과", progress);
        push("results", "측정 결과", results);
        push("anomalies", "특이사항", anomalies);
        push("followups", "후속 조치", followups);

        // 중복 질문 제거
        let mut seen = BTreeSet::new();
        let questions = questions
            .into_iter()
            .filter(|(t, _)| seen.insert(t.clone()))
            .enumerate()
            .map(|(i, (text, sources))| Question { id: format!("q{}", i + 1), text, sources: dedup(sources) })
            .collect();

        NotebookContent { title: exp.title.clone(), sections, measurements: rows, questions }
    }
}

fn dedup(v: Vec<String>) -> Vec<String> {
    let mut seen = BTreeSet::new();
    v.into_iter().filter(|x| seen.insert(x.clone())).collect()
}

fn fmt_num(v: f64) -> String {
    format!("{v}")
}

/// 연구자가 편집한 리비전이 근거 없는 문장을 포함하지 않는지,
/// 그리고 근거 ID가 실제 이 실험의 기록을 가리키는지 확인한다.
pub fn validate_sources(content: &NotebookContent, events: &[Event]) -> Result<(), String> {
    let ids: BTreeSet<&str> = events.iter().map(|e| e.id.as_str()).collect();
    for s in content.sections.iter().flat_map(|s| &s.sentences) {
        for src in &s.sources {
            if !ids.contains(src.as_str()) {
                return Err(format!("문장 '{}'의 근거 기록({src})이 이 실험에 없습니다", s.text));
            }
        }
        if s.origin == "ai" && s.sources.is_empty() {
            return Err(format!("AI 문장 '{}'에 근거 기록이 없습니다", s.text));
        }
        if !matches!(s.origin.as_str(), "ai" | "researcher") {
            return Err(format!("알 수 없는 문장 출처: {}", s.origin));
        }
    }
    Ok(())
}
