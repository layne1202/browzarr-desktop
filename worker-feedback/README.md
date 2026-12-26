# Pelagic Feedback Worker (Scheme 1)

Cloudflare Worker + D1 + Cron Trigger (`0 4 * * 6` UTC = **每周六中午 12:00 CST**).
**桌面端不含任何 SMTP 密钥或 API Token。**

- **Live Worker URL**: `https://pelagic-feedback-api.layne12021.workers.dev`
- **D1 Database**: `pelagic-feedback-db` (`c8094721-bd41-4757-9e3e-19fb53e5a144`)
- **Cron Schedule**: `0 4 * * 6` (Saturday 12:00 CST)

## 开启每周六邮件投递（二选一）

### 方式 A：Resend（最省心，30 秒）
在 Cloudflare Dashboard → Workers & Pages → `pelagic-feedback-api` → Settings → Variables and Secrets 添加：
- `DIGEST_TO`: 你的复旦邮箱（Secret 或 Plaintext）
- `RESEND_API_KEY`: 从 resend.com 获取的 API Key（Secret）
- `DIGEST_FROM`: （可选）已验证发件地址；未设置时默认 `Pelagic Feedback <onboarding@resend.dev>`（注意 Resend 测试发件域仅能发送到你注册 Resend 的邮箱）

### 方式 B：Cloudflare Email Sending
1. 在 Cloudflare Dashboard 给 `c6si.com`（或 `zhenguowang.dpdns.org`）启用 Email Sending 并完成 DNS 验证。
2. 给 Worker 添加 `EMAIL` `send_email` 绑定，并设置变量 `DIGEST_TO` 和 `DIGEST_FROM`。

## 管理端查询（可选）
设置 `ADMIN_TOKEN` Secret 后可调用：
- `GET /api/digest`（Header: `Authorization: Bearer <ADMIN_TOKEN>`）预览待发送反馈
- `POST /api/digest/send` 立即触发一次汇总发送并标记 `emailed_at`
