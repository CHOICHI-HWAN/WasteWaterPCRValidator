//! 실험일지 문서 출력(Markdown). 각 문장 옆에 근거 기록 번호를 달고,
//! 문서 끝에 원본 기록 목록(시각·해시)과 서명·리비전 해시를 첨부한다.

use std::collections::HashMap;
use std::fmt::Write;

use chrono::{DateTime, FixedOffset};

use crate::models::*;

pub fn to_markdown(exp: &Experiment, rev: &Revision, events: &[Event], tz: FixedOffset, audit_ok: bool) -> String {
    let local = |ts: &str| {
        DateTime::parse_from_rfc3339(ts)
            .map(|t| t.with_timezone(&tz).format("%Y-%m-%d %H:%M:%S").to_string())
            .unwrap_or_else(|_| ts.to_string())
    };
    // 이벤트 ID → 문서 내 근거 번호(E1, E2, …)
    let index: HashMap<&str, usize> = events.iter().enumerate().map(|(i, e)| (e.id.as_str(), i + 1)).collect();
    let refs = |sources: &[String]| -> String {
        let mut nums: Vec<usize> = sources.iter().filter_map(|s| index.get(s.as_str()).copied()).collect();
        nums.sort_unstable();
        nums.dedup();
        if nums.is_empty() {
            String::new()
        } else if nums.len() > 6 {
            format!(" [E{}–E{}]", nums[0], nums[nums.len() - 1])
        } else {
            format!(" [{}]", nums.iter().map(|n| format!("E{n}")).collect::<Vec<_>>().join(", "))
        }
    };

    let mut md = String::new();
    let c = &rev.content;
    let _ = writeln!(md, "# 실험일지 — {}\n", c.title);
    let status = if rev.status == "final" { "확정" } else { "초안(검토 전)" };
    let _ = writeln!(md, "| 항목 | 내용 |\n|---|---|");
    let _ = writeln!(md, "| 검사 ID | `{}` |", exp.id);
    let _ = writeln!(md, "| 시작 | {} |", local(&exp.started_at));
    let _ = writeln!(md, "| 문서 상태 | {status} · 리비전 v{} |", rev.version);
    if let (Some(by), Some(at)) = (&rev.signed_by, &rev.signed_at) {
        let _ = writeln!(md, "| 확정(서명) | {by} · {} |", local(at));
    }
    let _ = writeln!(md, "\n> ◇ = AI가 원본 기록을 정리한 문장 · ◆ = 연구자가 직접 작성/수정한 문장 · [E번호] = 근거 원본 기록\n");

    for s in &c.sections {
        let _ = writeln!(md, "## {}\n", s.heading);
        for st in &s.sentences {
            let mark = if st.origin == "ai" { "◇" } else { "◆" };
            let _ = writeln!(md, "- {mark} {}{}", st.text, refs(&st.sources));
        }
        md.push('\n');
    }

    if !c.measurements.is_empty() {
        let _ = writeln!(md, "## 측정값 표\n\n| 시각 | 검체 | 값 | 단위 | 출처 | 근거 |\n|---|---|---|---|---|---|");
        for m in &c.measurements {
            let origin = match m.origin.as_str() {
                "structured" => "직접 입력",
                "typed" => "메모",
                "stt" => "음성 인식",
                "ocr" => "OCR",
                o => o,
            };
            let _ = writeln!(
                md, "| {} | {} | {} | {} | {origin} |{} |",
                m.time, m.sample.as_deref().unwrap_or("확인 필요"), m.value, m.unit, refs(std::slice::from_ref(&m.source))
            );
        }
        md.push('\n');
    }

    if !c.questions.is_empty() {
        let heading = if rev.status == "final" { "확정 시점 미해결 확인 사항" } else { "연구자 확인 필요" };
        let _ = writeln!(md, "## {heading}\n");
        for q in &c.questions {
            let _ = writeln!(md, "- [ ] {}{}", q.text, refs(&q.sources));
        }
        md.push('\n');
    }

    let _ = writeln!(md, "## 원본 기록 목록\n\n| 번호 | 입력 시각 | 서버 수신 | 유형 | 작성자 | 텍스트 출처 | 원본 SHA-256 |\n|---|---|---|---|---|---|---|");
    for (i, e) in events.iter().enumerate() {
        let origin = match e.text_origin {
            TextOrigin::Typed => "직접 입력",
            TextOrigin::Stt => "음성 인식",
            TextOrigin::Ocr => "OCR",
        };
        let hash = e.file.as_ref().map(|f| format!("`{}`", f.sha256)).unwrap_or_else(|| "—".into());
        let _ = writeln!(
            md, "| E{} | {} | {} | {} | {} | {origin} | {hash} |",
            i + 1, local(&e.captured_at), local(&e.received_at), e.kind.label(), e.author
        );
    }

    let _ = writeln!(md, "\n---\n");
    let _ = writeln!(md, "- 리비전 내용 SHA-256: `{}`", rev.content_sha256);
    let _ = writeln!(md, "- 감사 로그 해시 체인 검증: {}", if audit_ok { "정상" } else { "**불일치 — 관리자 확인 필요**" });
    let _ = writeln!(md, "- 이 문서는 LabLog AI가 원본 기록으로부터 생성했습니다. AI 문장(◇)은 연구자의 검토를 거쳐야 하며 원본 기록을 대체하지 않습니다.");
    md
}
