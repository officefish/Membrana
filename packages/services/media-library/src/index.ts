/**
 * @membrana/media-library-service — sample library (buffer, collections, storage port).
 * @see docs/MEDIA_LIBRARY_ARCHITECTURE.md
 */

export {
  BUFFER_COLLECTION_ID,
  TARIFF_DATASET_COLLECTION_ID,
  TARIFF_DATASET_SYSTEM_KEY,
  RECORDING_SESSION_SYSTEM_KEY,
  FREE_V1_CATALOG_ID,
  DEFAULT_LOCAL_QUOTA_BYTES,
  DEFAULT_MAX_BUFFER_SAMPLES,
  DEFAULT_MEDIA_LIBRARY_CONFIG,
  DEFAULT_SAMPLES_PAGE_SIZE,
  type MediaLibraryConfig,
} from './constants.js';

export {
  RECORDING_SESSION_FOLDER_LABEL,
  SYSTEM_DATASET_LABEL,
  canMoveSamplesOut,
  collectionDisplayName,
  isRecordingSessionFolder,
  sessionFolderDisplayName,
  systemCollectionBadge,
} from './recording-session-folder.js';

/** Правило страницы стоит рядом с размером страницы — одно место на кабинет и Studio (#2505).
 *  Дверь и оболочка Electron держат свои объявления того же числа — см. шапку `samples-page.ts`. */
export {
  clampSamplesPage,
  resolveSamplesPageWindow,
  type SamplesPageWindow,
} from './samples-page.js';

export type {
  DeleteByIdsOutcome,
  BufferCleanupPlanOutcome,
  BufferCleanupPlanRequest,
  BufferCleanupPlanRow,
  LibraryChartListPick,
  LibraryChartListRefusal,
  LibraryChartListRequest,
  LibraryChartListRunOutcome,
  SessionDigestRequest,
  SessionDigestSound,
  SessionDigestRunOutcome,
  LibraryDuplicatesRequest,
  LibraryDuplicateRef,
  LibraryDuplicateGroup,
  LibraryDuplicatesRunOutcome,
  Collection,
  CollectionDetectorBatchRequest,
  CollectionDetectorBatchRunOutcome,
  CollectionDetectorBatchSampleResult,
  CollectionDetectorBatchVerdict,
  CollectionKind,
  MediaLibrarySnapshot,
  MediaLibraryLoadState,
  MediaSample,
  MediaPluginManifest,
  MediaPluginState,
  MoveBatchOutcome,
  MoveBatchPlan,
  MoveBatchStay,
  MoveBatchStayReason,
  NewSampleMeta,
  SampleLabel,
  SampleSource,
  StorageBackendKind,
  StorageQuota,
  UpdateSampleLabelNotes,
  PaginatedSamples,
  ImportBlobOptions,
} from './types.js';

export {
  LABEL_MANIFEST_SCHEMA,
  buildLabelManifest,
  readLabelManifest,
  type BuildLabelManifestInput,
  type LabelManifest,
  type LabelManifestEntry,
  type LabelManifestReadResult,
  type LabelManifestRefusal,
  type LabelManifestRefusalReason,
} from './label-manifest.js';

export {
  DELETION_GATE_CLOSED,
  EVIDENCE_WINDOWS,
  deletionAcknowledgementRisk,
  deletionGateReducer,
  isDeletionBlocked,
  windowByTimeOnly,
  type DeletionGateEvent,
  type DeletionGateState,
  type DeletionRisk,
  assessDeletion,
  assessDeletionValue,
  evidenceWindowOf,
  type DeletionValueContext,
  type DeletionValueLevel,
  type DeletionValueSummary,
  type DeletionValueVerdict,
  type EvidenceWindow,
} from './deletion-value.js';
export {
  SELECT_ALL_SHOWN_LABEL,
  allShownPicked,
  bulkDeleteLabel,
  forgetPicks,
  pickedShownIds,
  toggleAllShown,
  togglePick,
} from './bulk-selection.js';

/**
 * Форма открытого API библиотеки — блок `contract` коворка `cowork-library-open-api`.
 *
 * Экспорт вносит КООРДИНАТОР на интеграции: общая точка пакета была вне зоны блока по правилу
 * изоляции, и блок её намеренно не трогал — `src/open-api/index.ts` говорит об этом прямо.
 */
export * from './open-api/index.js';

export {
  LIBRARY_CHART_LIST_CRITERIA,
  LIBRARY_CHART_LIST_VOLUMES,
  dateInputToIsoWindow,
} from './library-chart-list.js';

export {
  BUFFER_CLEANUP_PRINCIPLES,
  BUFFER_CLEANUP_VOLUMES,
  describeCleanupPlan,
  isBufferCleanupVolume,
  isPinnedByHuman,
  isReadOnlyCollection,
  planBufferCleanup,
  type BufferCleanupPlan,
  type BufferCleanupPrinciple,
  type BufferCleanupVolume,
  type ProtectedSample,
  type SampleReference,
} from './buffer-cleanup.js';

export { BUFFER_MANAGER_MANIFEST, BUFFER_MANAGER_ID } from './buffer-manager-manifest.js';
export {
  BUFFER_AUTO_CLEANUP_RATIO,
  BUFFER_STOP_RATIO,
  BUFFER_STOP_WARN_RATIO,
  stopDecision,
  stopDecisionOf,
  type BufferFill,
  type BufferPressurePolicy,
  type BufferStopAction,
  type BufferStopVerdict,
} from './buffer-stop.js';

export type { IStorageBackend } from './ports/storage-backend.js';
export type { IElectronMediaLibraryPort } from './ports/electron-media-library-port.js';

export {
  MemoryStorageBackend,
  createBrowserLimitedStorageBackend,
  type MemoryStorageBackendOptions,
} from './backends/memory-storage-backend.js';

export {
  ElectronFsStorageBackend,
  createElectronFsStorageBackend,
} from './backends/electron-fs-storage-backend.js';

export {
  ServerStorageBackend,
  createServerStorageBackend,
  parseSampleRefusal,
  type SampleRefusal,
  type SampleRefusalAxis,
  type SampleRefusalListener,
  type SampleUploadGate,
  type ServerStorageBackendConfig,
} from './backends/server-storage-backend.js';

export {
  setMediaLibraryTraceHook,
  setMediaLibraryTraceIdProvider,
  resolveMediaLibraryTraceId,
  mediaLibraryTrace,
  type MediaLibraryTraceHook,
} from './media-library-trace.js';

export {
  MediaLibraryService,
  createMediaLibraryService,
  configureDefaultMediaLibraryService,
  getDefaultMediaLibraryService,
  resetDefaultMediaLibraryServiceForTests,
  setDefaultMediaLibraryServiceForTests,
  subscribeDefaultMediaLibraryService,
} from './media-library-service.js';

export { useMediaLibrary, type UseMediaLibraryResult } from './hooks.js';

export {
  QUOTA_WARNING_RATIO,
  getBufferQuotaLevel,
  getQuotaLevel,
  isBufferQuotaFull,
  isBufferRecordingBlocked,
  isBufferSampleCountCapActive,
  isQuotaFull,
  isQuotaWarning,
  resolveBufferQuota,
  resolveMediaLibraryStorageMode,
  type MediaLibraryStorageMode,
  type QuotaLevel,
} from './quota-status.js';

export {
  DEFAULT_BUNDLED_CATALOG_MANIFEST_URL,
  fetchBundledCatalogManifest,
  loadBundledCatalogManifestFromRepo,
  seedBundledCatalogIfEmpty,
  type BundledCatalogManifest,
  type BundledCatalogManifestEntry,
  type BundledCatalogSeedOptions,
} from './bundled-catalog.js';

export {
  SAMPLE_LABEL_OPTIONS,
  sampleLabelBadgeClass,
  sampleLabelFromStorage,
  sampleLabelTitle,
} from './sample-label-display.js';

export {
  MEDIA_LIBRARY_HUB,
  type MediaLibraryCaptureCancelPayload,
  type MediaLibraryCaptureFormat,
  type MediaLibraryCaptureStartPayload,
  type MediaLibraryCaptureStopPayload,
  type MediaLibraryCaptureStopReason,
  type MediaLibraryHubEventName,
  type MediaLibraryQuotaUpdatedPayload,
  type MediaLibraryRecordingMode,
  type MediaLibrarySampleImportedPayload,
} from './hub-events.js';
