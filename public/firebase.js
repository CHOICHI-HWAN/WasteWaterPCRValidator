// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// Firebase 초기화 (웹 apiKey는 공개 식별자이며 접근 제어는 Security Rules로 한다)
import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import { getAnalytics, isSupported } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-analytics.js';
import { firebaseConfig } from './firebase-config.js';

export { firebaseConfig };
export const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
isSupported().then((ok) => ok && getAnalytics(app)).catch(() => {});
