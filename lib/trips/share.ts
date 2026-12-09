import { createHash, randomBytes } from "node:crypto";

/** 分享令牌只随创建响应返回一次；数据库仅存 SHA-256 哈希。 */
export const newShareToken = () => randomBytes(24).toString("base64url");

export const shareTokenHash = (token: string) =>
  createHash("sha256").update(token).digest("hex");

export const SHARE_DEFAULT_DAYS = 7;
export const SHARE_MAX_DAYS = 90;