import { MediaLibraryQuotaBanner } from '@/components/MediaLibraryQuotaBanner';
import { CabinetSampleCollectionBody } from '@/components/sample-library/CabinetSampleCollectionBody';
import { BatchDetectorRunPanel } from '@/components/sample-library/BatchDetectorRunPanel';
import type { CabinetSampleLibraryModel } from '@/lib/useCabinetSampleLibrary';
import { CHART_LIST_CRITERIA } from '@/plugins/chart-list/chartList';
import {
  BUFFER_COLLECTION_ID,
  isBufferQuotaFull,
  sessionFolderDisplayName,
  systemCollectionBadge,
} from '@membrana/media-library-service';

export type SampleLibraryMainPanelProps = Pick<
  CabinetSampleLibraryModel,
  | 'selection'
  | 'catalog'
  | 'isOfflineView'
  | 'isCatalogView'
  | 'catalogPlaybackBlocked'
  | 'catalogSamples'
  | 'libLoading'
  | 'playback'
  | 'playbackDisabled'
  | 'selectedPlaybackSample'
  | 'handleSelectPlaybackSample'
  | 'handleTogglePlayback'
  | 'handleExportSelected'
  | 'active'
  | 'activeNodeLabel'
  | 'snapshot'
  | 'selectedCollection'
  | 'readOnlyCollection'
  | 'quotaBlocked'
  | 'canMutate'
  | 'canMoveOut'
  | 'handleImport'
  | 'nodeSamples'
  | 'moveTargets'
  | 'handleRemove'
  | 'handleMove'
  | 'handleExport'
  | 'canLabelCatalog'
  | 'labelSavingId'
  | 'labelStates'
  | 'labelAnnotateError'
  | 'handlePatchCatalogLabelNotes'
  | 'handlePatchNodeLabelNotes'
  | 'isTariffDataset'
  | 'setSamplesPage'
  | 'samplesPageLoading'
  | 'samplesPagination'
  | 'detectorBatch'
  | 'handleRunDetectorBatch'
>;

export function SampleLibraryMainPanel({
  selection,
  catalog,
  isOfflineView,
  isCatalogView,
  catalogPlaybackBlocked,
  catalogSamples,
  libLoading,
  playback,
  playbackDisabled,
  selectedPlaybackSample,
  handleSelectPlaybackSample,
  handleTogglePlayback,
  handleExportSelected,
  active,
  activeNodeLabel,
  snapshot,
  selectedCollection,
  readOnlyCollection,
  quotaBlocked,
  canMutate,
  canMoveOut,
  handleImport,
  nodeSamples,
  moveTargets,
  handleRemove,
  handleMove,
  handleExport,
  canLabelCatalog,
  labelSavingId,
  labelStates,
  labelAnnotateError,
  handlePatchCatalogLabelNotes,
  handlePatchNodeLabelNotes,
  isTariffDataset,
  setSamplesPage,
  samplesPageLoading,
  samplesPagination,
  detectorBatch,
  handleRunDetectorBatch,
}: SampleLibraryMainPanelProps) {
  /**
   * Показывать ли орган переноса в строке.
   *
   * Прежде дверь была нарисована ТОЛЬКО в буфере (`selection.collectionId ===
   * BUFFER_COLLECTION_ID`), хотя этого не требовал никто: `canMutate` уже запрещает менять
   * пробы в наборах только для чтения, `moveTargets` уже исключает буфер, системные и текущий,
   * а сервер блокирует лишь тарифный набор и перенос в тот же самый. Условие снято — переносить
   * можно из любого набора, где вообще разрешено менять пробы.
   *
   * Прежнее имя пропа (`showMoveFromBuffer`) само несло привязку: оставить его значило бы
   * оставить дефект в словаре, сняв его в коде.
   */
  const showMove = selection.kind === 'node' && moveTargets.length > 0;
  // «Папка сессии» либо «системный датасет»; критерий в имени папки — словами (c1, M4 К7).
  const systemBadge = systemCollectionBadge(selectedCollection);
  const collectionTitle = selectedCollection
    ? sessionFolderDisplayName(selectedCollection.name, CHART_LIST_CRITERIA)
    : '—';
  const bufferFull =
    selection.kind === 'node' &&
    selection.collectionId === BUFFER_COLLECTION_ID &&
    isBufferQuotaFull(snapshot.quota);

  if (isOfflineView && selection.kind === 'node-offline') {
    return (
      <section className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="rounded-lg border border-dashed border-base-300 bg-base-200/30 p-8 text-center">
          <p className="text-lg font-medium">Узел «{selection.label}» offline</p>
          <p className="mt-2 text-sm text-base-content/60">
            Данные буфера и пользовательских коллекций находятся на полевом клиенте (Electron или
            сессия браузера). Подключите узел через ключ доступа, чтобы управлять библиотекой
            удалённо.
          </p>
        </div>
      </section>
    );
  }

  if (isCatalogView) {
    return (
      <section className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="min-w-0 text-lg font-semibold">
            <span className="block truncate">Базовый набор</span>
            {catalog ? (
              <span className="block truncate font-mono text-sm font-normal text-base-content/60">
                {catalog.catalogId}
              </span>
            ) : null}
          </h2>
          {catalog ? (
            <span className="badge badge-ghost badge-sm shrink-0 tabular-nums">
              {catalog.sampleCount} сэмплов
            </span>
          ) : null}
          <span className="badge badge-neutral badge-sm shrink-0">системный датасет</span>
          {canLabelCatalog ? (
            <span className="ml-auto shrink-0 text-sm text-success">Разметка ground truth (admin)</span>
          ) : (
            <span className="ml-auto shrink-0 text-sm text-base-content/60">Только чтение</span>
          )}
        </div>
        {catalogPlaybackBlocked ? (
          <div className="alert alert-warning text-sm">
            Нет связанного узла — метаданные доступны, воспроизведение появится после pairing.
          </div>
        ) : null}
        <CabinetSampleCollectionBody
          libLoading={libLoading}
          playback={playback}
          playbackDisabled={playbackDisabled}
          selectedSample={selectedPlaybackSample}
          rows={catalogSamples}
          mode="catalog"
          onSelectRow={(row) => void handleSelectPlaybackSample(row, 'catalog')}
          onTogglePlay={(row) => void handleTogglePlayback(row, 'catalog')}
          onExportSelected={
            selectedPlaybackSample && active ? () => void handleExportSelected() : undefined
          }
          canLabelAnnotate={canLabelCatalog}
          labelSavingId={labelSavingId}
          labelStates={labelStates}
          labelAnnotateError={labelAnnotateError}
          onSaveLabelNotes={(id, patch) => void handlePatchCatalogLabelNotes(id, patch)}
          samplesPage={samplesPagination.page}
          samplesTotalPages={samplesPagination.totalPages}
          samplesTotal={samplesPagination.total}
          samplesPageSize={samplesPagination.limit}
          samplesPageLoading={samplesPageLoading}
          onSamplesPageChange={setSamplesPage}
        />
      </section>
    );
  }

  return (
    <section className="flex min-w-0 flex-1 flex-col gap-3">
      {active ? (
        <MediaLibraryQuotaBanner quota={snapshot.quota} nodeLabel={activeNodeLabel} />
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">{collectionTitle}</h2>
        {selectedCollection ? (
          <span className="badge badge-ghost badge-sm tabular-nums">
            {selectedCollection.sampleCount ?? samplesPagination.total} сэмплов
          </span>
        ) : null}
        {systemBadge ? <span className="badge badge-neutral badge-sm">{systemBadge}</span> : null}
        {readOnlyCollection ? (
          <span className="ml-auto text-sm text-base-content/60">Только чтение</span>
        ) : (
          <label
            className={`btn btn-sm btn-primary ml-auto cursor-pointer ${
              quotaBlocked || !canMutate ? 'btn-disabled pointer-events-none opacity-50' : ''
            }`}
            title={
              quotaBlocked ? 'Квота исчерпана — удалите сэмплы или освободите место' : undefined
            }
          >
            Импорт WAV
            <input
              type="file"
              accept="audio/*,.wav"
              className="hidden"
              disabled={quotaBlocked || !canMutate}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleImport(file);
                e.target.value = '';
              }}
            />
          </label>
        )}
      </div>
      <BatchDetectorRunPanel
        state={detectorBatch.state}
        outcome={detectorBatch.outcome}
        error={detectorBatch.error}
        bufferFull={bufferFull}
        disabled={!active}
        onRun={() => void handleRunDetectorBatch()}
      />
      <CabinetSampleCollectionBody
        libLoading={libLoading}
        playback={playback}
        playbackDisabled={playbackDisabled}
        selectedSample={selectedPlaybackSample}
        rows={nodeSamples}
        mode="node"
        onSelectRow={(row) => void handleSelectPlaybackSample(row, 'node')}
        onTogglePlay={(row) => void handleTogglePlayback(row, 'node')}
        onExportSelected={
          selectedPlaybackSample && active ? () => void handleExportSelected() : undefined
        }
        readOnly={readOnlyCollection}
        canMutate={canMoveOut}
        showMove={showMove}
        moveTargets={moveTargets}
        onRemove={(id) => void handleRemove(id)}
        onMove={(id, toId) => void handleMove(id, toId)}
        onExport={(sample) => void handleExport(sample)}
        canLabelAnnotate={!isTariffDataset && active}
        labelSavingId={labelSavingId}
        labelStates={labelStates}
        labelAnnotateError={labelAnnotateError}
        onSaveLabelNotes={(id, patch) => void handlePatchNodeLabelNotes(id, patch)}
        samplesPage={samplesPagination.page}
        samplesTotalPages={samplesPagination.totalPages}
        samplesTotal={samplesPagination.total}
        samplesPageSize={samplesPagination.limit}
        samplesPageLoading={samplesPageLoading}
        onSamplesPageChange={setSamplesPage}
      />
    </section>
  );
}
