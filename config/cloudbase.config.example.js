/**
 * 腾讯云 CloudBase 本地配置模板
 *
 * 使用步骤：
 *   1. 复制本文件为 config/cloudbase.config.js（该文件已在 .gitignore 中，严禁提交到仓库）
 *   2. 在腾讯云 CloudBase 控制台创建免费体验环境（开启 PostgreSQL PG 模式）
 *   3. 填入你的环境 ID、地域与云函数 HTTP 访问域名
 *   4. 刷新页面后，系统将自动从本地 Mock 模式切换为真实 CloudBase 多端同步
 */

export default {
  // 必填：腾讯云 CloudBase 环境 ID（形如 cloud1-xxxxxxxxxx）
  envId: '',

  // 可选：地域（默认 ap-shanghai）
  region: 'ap-shanghai',

  // 必填：CloudBase 云函数 HTTP 触发器域名（不要填密钥，密钥仅保存在云端环境变量）
  endpoint: '',

  // 可选：同步云函数名称（对应 cloudbase/functions/sync-records）
  syncFunctionName: 'sync-records',

  // 团队组织 ID（与 PostgreSQL user_memberships.org_id 对齐，用于 RLS 隔离）
  orgId: 'default-org',
};
