/**
 * БЛОК «СЕССИИ ЗАПИСИ» НА КАРТОЧКЕ УЗЛА (p2 #2736). Три вида: прибор не связан — фраза и НИ ОДНОГО
 * запроса (связку знает список узлов, дверь о ней молчит); действует общая политика мембраны — слова
 * без полей; своя политика прибора — те же поля и то же правило подтверждения, что на карточке мембраны.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  fetchNodeSessionPolicy,
  setNodeSessionPolicy,
  type NodeSessionPolicyRead,
  type SessionPolicyView,
} from '@/api/membrane';
import { SessionPolicyEditor } from '@/components/membrane/SessionPolicyCard';
import { describeSessionPolicy } from '@/components/membrane/sessionPolicyForm';

/** Высота, которую держит и заглушка чтения, и форма связанного прибора: блок не прыгает, когда форма пришла. */
export const FORM_RESERVED_HEIGHT = 'min-h-36';

export const NODE_UNPAIRED_TEXT = 'Прибор ещё не связан — настройки сессий появятся после связки';

export function NodeSessionPolicyBlock({
  nodeId,
  paired,
  onOpenMembrane,
  reader = fetchNodeSessionPolicy,
  writer = setNodeSessionPolicy,
}: {
  nodeId: string;
  /** Из списка узлов (`node.device != null`): дверь политики о связке не сообщает. */
  paired: boolean;
  /** Переход к карточке мембраны; не задан — указатель словами. */
  onOpenMembrane?: () => void;
  reader?: typeof fetchNodeSessionPolicy;
  writer?: typeof setNodeSessionPolicy;
}) {
  const [view, setView] = useState<NodeSessionPolicyRead | null>(null);
  /**
   * Отказ и ошибка чтения хранятся ВМЕСТЕ с узлом и его связкой, к которым относятся: блок переживает
   * смену узла без перемонтирования, а чужой отказ («прибор не связан») на другом узле — ложь.
   */
  const scope = `${nodeId}|${paired}`;
  const [errorAt, setErrorAt] = useState<{ scope: string; text: string } | null>(null);
  const [refusalAt, setRefusalAt] = useState<{ scope: string; reason: 'binding_active' | 'node_not_paired' } | null>(null);
  const error = errorAt?.scope === scope ? errorAt.text : null;
  const refusal = refusalAt?.scope === scope ? refusalAt.reason : null;
  /** Номер чтения: ответ пишется в состояние, только если после него не началось новое и блок жив. */
  const readSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++readSeq.current;
    if (!paired) return;
    setErrorAt(null);
    setView(null);
    try {
      const next = await reader(nodeId);
      if (seq === readSeq.current) setView(next);
    } catch (e) {
      if (seq === readSeq.current) setErrorAt({ scope, text: e instanceof Error ? e.message : 'Политика сессий недоступна' });
    }
  }, [nodeId, paired, reader, scope]);

  useEffect(() => {
    void load();
    return () => {
      readSeq.current += 1;
    };
  }, [load]);

  const save = useCallback(
    async (policy: SessionPolicyView) => {
      const outcome = await writer(nodeId, policy);
      if (!outcome.ok && (outcome.reason === 'binding_active' || outcome.reason === 'node_not_paired')) {
        setRefusalAt({ scope, reason: outcome.reason });
        // Привязку включили, пока форма была открыта: перечитать, чтобы показать политику мембраны.
        if (outcome.reason === 'binding_active') void load();
      }
      return outcome;
    },
    [load, nodeId, scope, writer],
  );

  let body;
  if (!paired || refusal === 'node_not_paired') {
    body = <p className="mt-1 text-xs text-base-content/60">{NODE_UNPAIRED_TEXT}</p>;
  } else if (error) {
    body = (
      <div className="alert alert-error mt-2 py-2 text-sm" role="alert">
        <span>Не удалось прочитать политику сессий: {error}</span>
        <button type="button" className="btn btn-sm" onClick={() => void load()}>
          Повторить
        </button>
      </div>
    );
  } else if (!view) {
    body = (
      <div
        className={`skeleton mt-2 w-full ${FORM_RESERVED_HEIGHT}`}
        role="status"
        aria-busy="true"
        aria-label="Загрузка политики сессий"
      />
    );
  } else if (view.subject === 'membrane') {
    body = (
      <>
        {refusal === 'binding_active' ? (
          <p className="mt-1 text-xs text-warning" role="alert">
            Настройки прибора не сохранены: в мембране включено «Применить ко всем приборам».
          </p>
        ) : null}
        <p className="mt-1">{describeSessionPolicy(view.effectiveSessionPolicy)}</p>
        <p className="mt-1 text-xs text-base-content/60">
          {onOpenMembrane ? (
            <>
              Действует общая политика мембраны —{' '}
              <button type="button" className="link" onClick={onOpenMembrane}>
                открыть карточку мембраны
              </button>
            </>
          ) : (
            'Действует общая политика мембраны. Она задаётся в разделе «Мембрана», на карточке «Сессии записи».'
          )}
        </p>
      </>
    );
  } else {
    body = (
      <div className={`mt-2 ${FORM_RESERVED_HEIGHT}`}>
        <SessionPolicyEditor idPrefix={`node-${nodeId}`} initial={view.sessionPolicy} onSave={save} />
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-base-content/10 p-3 text-sm" data-testid="node-session-policy">
      <p className="font-medium">Сессии записи</p>
      {body}
    </div>
  );
}
