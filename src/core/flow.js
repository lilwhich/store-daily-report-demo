/**
 * 工作台 UI 流程状态机（审计修复 #15）
 * 四态流转：empty（待粘贴） -> parsed（核对与消歧） -> confirmed（四表复制回填） -> filled（四表全部打卡完成）
 * 纯函数派生，刷新页面后可 100% 恢复当前进度。
 */

export const FLOW_STATES = Object.freeze({
  EMPTY: 'empty',
  PARSED: 'parsed',
  CONFIRMED: 'confirmed',
  FILLED: 'filled',
});

/**
 * 派生当前数据归属日的工作台状态
 * @param {{
 *   draft: object|null,
 *   recordsForDate: Array,
 *   fillCards: Array,
 *   forceStep?: string|null
 * }} ctx
 */
export function deriveFlowState({ draft, recordsForDate = [], fillCards = [], forceStep = null }) {
  const hasUnconfirmedParse = Boolean(
    draft &&
      draft.parsedResult &&
      (draft.parsedResult.rows?.length > 0 || draft.parsedResult.pending?.length > 0)
  );
  const hasConfirmedRecords = (recordsForDate || []).length > 0;
  const allFourFilledAndFresh =
    hasConfirmedRecords &&
    fillCards.length === 4 &&
    fillCards.every((c) => c.filled && !c.stale);

  let naturalState = FLOW_STATES.EMPTY;
  if (hasUnconfirmedParse) {
    naturalState = FLOW_STATES.PARSED;
  } else if (allFourFilledAndFresh) {
    naturalState = FLOW_STATES.FILLED;
  } else if (hasConfirmedRecords) {
    naturalState = FLOW_STATES.CONFIRMED;
  }

  // 允许用户在已入表后主动切回 EMPTY（追加粘贴新一批补报聊天记录），但不允许未确认入表前跳去 CONFIRMED/FILLED
  let activeState = naturalState;
  if (forceStep === FLOW_STATES.EMPTY) {
    activeState = FLOW_STATES.EMPTY;
  } else if (forceStep === FLOW_STATES.CONFIRMED && hasConfirmedRecords && !hasUnconfirmedParse) {
    activeState = FLOW_STATES.CONFIRMED;
  }

  return {
    state: activeState,
    naturalState,
    hasUnconfirmedParse,
    hasConfirmedRecords,
    allFourFilledAndFresh,
    fillLocked: !hasConfirmedRecords || hasUnconfirmedParse,
  };
}

/**
 * 校验当前核对结果是否满足"确认入表"前置条件
 */
export function canConfirmImport(parsedResult) {
  if (!parsedResult) {
    return { ok: false, reason: '请先粘贴聊天记录并执行解析' };
  }
  const pendingCount = parsedResult.pending?.length || 0;
  if (pendingCount > 0) {
    return {
      ok: false,
      reason: `还有 ${pendingCount} 条待确认汇报（未知昵称 / 多店歧义 / 模糊数字），请先在上方逐条指定门店、确认数值或忽略后再入表`,
    };
  }
  if (!parsedResult.rows || parsedResult.rows.length === 0) {
    return { ok: false, reason: '当前没有可入表的有效门店汇报' };
  }
  return { ok: true, reason: '' };
}

/**
 * 判断重新解析或清空草稿前是否需要弹窗保护用户在核对表里的手动改数
 */
export function getDraftEditProtection(draft) {
  const editedCount = Number(draft?.editedCount) || 0;
  if (editedCount > 0) {
    return {
      needsConfirm: true,
      editedCount,
      message: `当前核对表中已有 ${editedCount} 处手动修改（或消歧确认），继续操作将丢弃这些未入表的修改，确定继续吗？`,
    };
  }
  return { needsConfirm: false, editedCount: 0, message: '' };
}
