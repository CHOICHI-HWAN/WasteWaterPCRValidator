// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// 도구(프로그램) 목록 — 관리자 화면의 접근 권한 체크박스와 메인 화면의 카드/탭 숨김이 같은 키를 쓴다.
export const TOOLS = [
  { key: 'main', label: '직선성 검증' },
  { key: 'probit', label: 'Probit' },
  { key: 'logger', label: '검사일지' },
  { key: 'eds', label: '결과정리(7500FAST)' },
  { key: 'biorad', label: '결과정리(Bio-Rad)' },
  { key: 'qc', label: '내부정도관리' },
  { key: 'prnt', label: 'PRNT' },
];
export const TOOL_KEYS = TOOLS.map((t) => t.key);
