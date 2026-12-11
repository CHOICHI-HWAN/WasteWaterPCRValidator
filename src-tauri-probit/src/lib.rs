// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// Probit(LoD) 전용 데스크톱 앱 — 같은 ../public 웹 앱에서 index.html?only=probit로 열어
// Probit 화면만 보이게 한다(다른 도구 탭·도구 선택 화면은 app.js가 숨김).
// 파일 저장은 Windows 의 "다른 이름으로 저장" 창(dialog)과 fs 플러그인으로 처리한다.

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .run(tauri::generate_context!())
        .expect("앱을 실행하지 못했어요");
}
