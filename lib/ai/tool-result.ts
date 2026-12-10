/**
 * 工具结果按字段压缩：在字符预算内尽量保留完整 JSON 结构与关键事实，
 * 替代一刀切的尾部硬截断（硬截断会产生非法 JSON 并丢失尾部关键字段）。
 * URL/ID 等必须原样引用的字段永不截断；被省略的数组条目显式标注数量。
 */
const omittedKey =
  /^(polyline|geometry|raw|raw_data|rawData|raw_json|rawJson|debug|request_id|requestId)$/i;
const intactKey = /(url|uri|link|image|photo|pic|id)$/i;

type Tier = { stringCap: number; arrayCap: number; depthCap: number };
const tiers: Tier[] = [
  { stringCap: 1200, arrayCap: 8, depthCap: 6 },
  { stringCap: 600, arrayCap: 6, depthCap: 5 },
  { stringCap: 300, arrayCap: 4, depthCap: 4 },
  { stringCap: 160, arrayCap: 3, depthCap: 3 },
];

function compact(
  value: unknown,
  tier: Tier,
  key: string,
  depth: number,
): unknown {
  if (depth >= tier.depthCap) return "[omitted:depth]";
  if (typeof value === "string") {
    // 引用类字段（图片 URL、POI ID 等）必须原样保留，供模型逐字复制。
    if (
      value.length <= 2000 &&
      (/^https?:\/\//i.test(value) || intactKey.test(key))
    )
      return value;
    return value.length > tier.stringCap
      ? `${value.slice(0, tier.stringCap)}…[truncated]`
      : value;
  }
  if (Array.isArray(value)) {
    const kept = value
      .slice(0, tier.arrayCap)
      .map((item) => compact(item, tier, key, depth + 1));
    if (value.length > tier.arrayCap)
      kept.push(
        `[omitted ${value.length - tier.arrayCap} of ${value.length} items]`,
      );
    return kept;
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([entryKey]) => !omittedKey.test(entryKey))
        .slice(0, 40)
        .map(([entryKey, item]) => [
          entryKey,
          compact(item, tier, entryKey, depth + 1),
        ]),
    );
  }
  return value;
}

export function compressToolResult(content: string, maxChars = 8000): string {
  if (content.length <= maxChars) return content;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return `${content.slice(0, Math.max(0, maxChars - 24))}…[text-truncated]`;
  }
  for (const tier of tiers) {
    const serialized = JSON.stringify(compact(parsed, tier, "", 0));
    if (serialized.length <= maxChars) return serialized;
  }
  // 极端情况（超大数组、超长引用字段）仍超预算：保留头部并显式标注。
  return `${content.slice(0, Math.max(0, maxChars - 24))}…[json-truncated]`;
}