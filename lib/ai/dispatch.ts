export type DispatchDecision = {
  pendingPlanDecision: "accept" | "revise" | "reject" | "undecided";
  requestKind: "answer" | "plan" | "none";
};

const compact = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[\s，。！？、,.!?；;：:~～]+/g, "");

/**
 * Handles only high-confidence conversational controls. Ambiguous messages are
 * deliberately left to the semantic model instead of being guessed here.
 */
export function deterministicDispatch(
  message: string,
  hasPendingPlan: boolean,
): DispatchDecision | null {
  const text = compact(message);
  if (!text) return null;

  if (hasPendingPlan) {
    const rejectsPlan =
      /(不要|取消|放弃|作废)(这个|该|当前|现有)?(方案|行程|安排)/.test(text) ||
      /(这个|该|当前|现有)(方案|行程|安排)(不要|取消|放弃|作废)/.test(text);
    if (rejectsPlan)
      return { pendingPlanDecision: "reject", requestKind: "none" };

    const acceptsPlan =
      /^(就这样|这样就行|这样可以|可以了|没问题|挺好|满意|确认|确定|同意|采用|按这个|按此|照这个|照此|就按这个|就按此|不用改|无需改|不改了|不用调整|无需调整|不调整了|没有修改|没什么修改|不需要修改|不用了就这样|不了就这样)(吧|了|即可|就好|就行|可以)?$/.test(
        text,
      ) ||
      /(不用|不需要|无需|不了).{0,4}(改|调整|修改|建议|查询|补充).{0,4}(就这样|按这个|可以|行)/.test(
        text,
      ) ||
      /(没有|没什么|不需要|无需).{0,4}(改|调整|修改).{0,4}(就按|按此|按这个|就这样)/.test(
        text,
      );
    if (acceptsPlan)
      return { pendingPlanDecision: "accept", requestKind: "none" };

    const asksForRevision =
      /(改|调整|修改|换|删|增加|加上|重新)(一下|下|个)?(方案|行程|安排|景点|酒店|住宿|时间|路线)?/.test(
        text,
      ) || /(不太行|不合适|有问题|再规划|重新规划)/.test(text);
    if (asksForRevision)
      return { pendingPlanDecision: "revise", requestKind: "plan" };
  }

  return null;
}

export function dispatchAction(
  decision: DispatchDecision,
  hasPendingPlan: boolean,
) {
  const intent =
    decision.pendingPlanDecision === "accept" && hasPendingPlan
      ? "accept_pending_plan"
      : decision.pendingPlanDecision === "revise" ||
          decision.requestKind === "plan"
        ? "create_or_revise_plan"
        : "answer";
  return {
    action:
      intent === "accept_pending_plan"
        ? ("apply" as const)
        : intent === "create_or_revise_plan"
          ? ("plan" as const)
          : ("reply" as const),
    intent,
  };
}

/**
 * 高置信判断「纯结构调整」：只改既有行程的时间、时长、顺序、预算、锁定或备注，
 * 不涉及新地点、替换候选或票价/开放时间等实时事实。
 * 只有明确命中才返回 true；任何模糊表述都返回 false，交回模型按需查询。
 */
export function isStructuralOnlyTweak(message: string): boolean {
  const text = compact(message);
  if (!text || text.length > 120) return false;
  const tweak =
    /(改|调整|修改|推迟|提前|延后|挪|移|删|去掉|移除|锁定|解锁|压缩|缩短|延长|放慢|加快|对调|调换|互换|增加|减少)/.test(
      text,
    );
  const structuralTarget =
    /(时间|时刻|出发|开始|结束|几点|[0-9]点|小时|分钟|时长|顺序|先后|节奏|预算|费用|花费|锁定|解锁|备注|休息|午休|提前|推迟|延后)/.test(
      text,
    );
  const needsLiveFact =
    /(新增|加一个|加上|添加|增加一|换成|换个|替换|推荐|附近|周边|门票|票价|价格|多少钱|开放|预约|天气|航班|机票|火车|高铁|车票|怎么走|多远|多久能到|好玩|好吃)/.test(
      text,
    );
  return tweak && structuralTarget && !needsLiveFact;
}

const chineseDigits: Record<string, string> = {
  一: "1",
  二: "2",
  两: "2",
  三: "3",
  四: "4",
  五: "5",
  六: "6",
  七: "7",
  八: "8",
  九: "9",
  十: "10",
};

/**
 * 确认方案是否为覆盖多日的完整方案：至少两个不同天的标记且篇幅足够。
 * 依据权威方案内容而非固定 prompt 关键词判断，最小变更修订不会触发完整性校验。
 */
export function isFullPlanAnswer(answer: string): boolean {
  if (answer.length < 600) return false;
  const days = new Set(
    [...answer.matchAll(/第\s*([0-9一二两三四五六七八九十]+)\s*天|Day\s*(\d+)/gi)].map(
      (match) => {
        const raw = (match[1] || match[2] || "").toLowerCase();
        return chineseDigits[raw] || raw;
      },
    ),
  );
  return days.size >= 2;
}

export function looksLikePlanCandidate(message: string) {
  if (message.length < 600) return false;
  const hasPlanHeading = /(行程方案|完整行程|逐日行程|旅行方案)/.test(message);
  const hasDays = /(Day\s*1|第[一1]天).*(Day\s*2|第[二2]天)/is.test(message);
  const asksForConfirmation =
    /(你觉得这个方案|确认后|如果你满意|方案怎么样|正式写入行程)/.test(message);
  return hasPlanHeading && (hasDays || asksForConfirmation);
}
