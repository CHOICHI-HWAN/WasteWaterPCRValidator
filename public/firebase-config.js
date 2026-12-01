// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// Firebase 설정값만 모아 둔다(웹 apiKey는 공개 식별자이며 접근 제어는 Security Rules로 한다).
// firebase.js(접속 통계)와 auth-gate.js(로그인·승인)가 같이 쓴다 — 둘 다 이 설정으로 같은 Firebase 앱을 가리킨다.
export const firebaseConfig = {
  apiKey: 'AIzaSyDosiPaYwdJdqZ7_h93lQxvR949m7WqPqk',
  authDomain: 'wwpcr-e6fdf.firebaseapp.com',
  projectId: 'wwpcr-e6fdf',
  storageBucket: 'wwpcr-e6fdf.firebasestorage.app',
  messagingSenderId: '236177878194',
  appId: '1:236177878194:web:0b29511b22f6cc7c92edab',
  measurementId: 'G-6G5F734V1C',
};
