// 上限値と期限。設計書 docs/auth-endpoint-design.md §4.1 / §5.2 の数値。
// 本人承認済み（2026-12-25）。変更する場合は設計書も合わせて直すこと。
export const LIMITS = Object.freeze({
  // 招待コード有効期限: ホスト設定「招待コードの持続期間」で
  // 5/10/30/60分から選ぶ（本人決定 2026-12-27）。指定なし・
  // 範囲外は従来どおり10分（旧クライアント互換）。
  codeTtlMs: 10 * 60 * 1000,
  codeTtlMinutesAllowed: Object.freeze([5, 10, 30, 60]),
  hostTokenTtlMs: 12 * 60 * 60 * 1000, // ホストトークン寿命上限 12時間
  participantTokenTtlMs: 10 * 60 * 1000, // 参加者トークン 10分
  maxActiveMeetings: 50, // 同時に有効な会議
  maxParticipantsPerCode: 32, // コード1つあたりの参加者
  joinFailuresPerIpWindow: 5, // IP単位 10分間に5回まで
  joinFailureWindowMs: 10 * 60 * 1000,
  lockBaseMs: 15 * 60 * 1000, // 超過で15分ロック、繰り返すと倍化
  lockMaxMs: 24 * 60 * 60 * 1000, // ロック上限 24時間
  maxJoinFailuresPerCode: 20, // 会議単位 累計20回でコード失効
  joinSuccessPerIpPerHour: 10, // 成功した参加 IP単位 1時間に10回まで
  creationsPerIpPerHour: 5, // 会議作成 IP単位 5件/時間
  creationsPerIpPerDay: 20, // 会議作成 IP単位 20件/日
  maxBodyBytes: 4 * 1024, // リクエスト本文 4KB
  ipRecordRetentionMs: 7 * 24 * 60 * 60 * 1000, // IPカウンタ保持 7日まで
  maxIpRecords: 5000, // IP記録の件数上限（超過分は古い順に追い出す）
});
