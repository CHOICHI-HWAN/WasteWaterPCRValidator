// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// lablog/web(LabLog AI 정적 PWA)을 public/lablog/로 복사해 wwpcr.web.app/lablog/ 에서 같이 서비스한다.
// public/lablog/는 이 스크립트가 만드는 결과물이라 git에는 안 올린다(.gitignore) — 원본은 lablog/web이다.
import { cpSync, rmSync, existsSync } from 'node:fs';
if (existsSync('public/lablog')) rmSync('public/lablog', { recursive: true, force: true });
cpSync('lablog/web', 'public/lablog', { recursive: true });
console.log('lablog synced');
