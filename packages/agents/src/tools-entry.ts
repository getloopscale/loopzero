/* eslint-disable max-lines -- a list of re-exports; its length is the SDK surface, not logic */
// M62 — `loopzero-agents/tools`: pass-through of `loopzero-sdk-tools`'s ready-made tool factories
// (`createReadFileTool`, `createShellTool`, … + `withName`/`withDescription`). These are stateless
// third-party factories — enriching them would be reinventing the SDK-tools' own sugar (blueprint Q5),
// so this is a pure re-export (parsimony Rung 9). The consumer imports its built-in tools from the
// LoopZero layer, not from `loopzero-sdk-tools` directly. `loopzero-sdk-tools` is a hard DEPENDENCY of
// this package, not an optional peer: this file re-exports it statically, so a missing copy would
// break the subpath at import time rather than degrade. (The manifest said "optional peer" in
// `peerDependenciesMeta` long after the move — orphan metadata the npm client never reads. Removed,
// and guarded, in backlog B-M67-01 item 6.)

// M90 — the list is NAMED, not `export *`.
//
// The decision not to wrap (rung 9, above) still holds: enumerating is not wrapping. What changes is
// something else — with `export *`, a symbol removed upstream simply stops existing on the surface
// and THIS layer's build passes; the consumer finds out at a call site. With explicit names, `tsc`
// points at the line. It is the property `auth-entry.ts` already had and these five did not.
//
// The surface is preserved WHOLE (measured: 93 symbols at 0.29; 112 at 0.34, parity identical to the source). Reducing it
// would be breaking for other consumers, and M73 already wrote the rule in `auth-entry.ts`:
// enriching never reduces. If a symbol is ever deliberately withheld, the reason comes written here.

export {
  BaseDirOutsideProjectRootError,
  buildEnvContext,
  buildRepoMap,
  CatastrophicCommandError,
  catastrophicShellReason,
  commandDenialReason,
  ContextMatchError,
  createApplyPatchTool,
  createBraveWebSearchAdapter,
  createCurrentTimeTool,
  createEditFileTool,
  createGenericHttpSearchAdapter,
  createGitDiffTool,
  createGitStatusTool,
  createGlobTool,
  createImageGenerateTool,
  createInteractiveShellTool,
  createListDirTool,
  createPlanModeTool,
  createQuestionTool,
  createReadFileTool,
  createRunVitestTool,
  createSearchTextTool,
  createSessionArtifactStore,
  createShellTool,
  createTextToSpeechTool,
  createTodolistTool,
  createUpdatePlanTool,
  createViewImageTool,
  createWebFetchTool,
  createWebSearchTool,
  createWriteFileTool,
  createWriteStdinTool,
  DEFAULT_MAX_AUDIO_BYTES,
  DEFAULT_MAX_GENERATED_IMAGE_BYTES,
  DEFAULT_MAX_IMAGE_BYTES,
  DEFAULT_MAX_PROMPT_CHARS,
  DEFAULT_MAX_TEXT_CHARS,
  DEFAULT_TOOL_GUIDANCE,
  denyCatastrophicCommands,
  formatCode,
  formatDiff,
  formatError,
  formatFileList,
  injectGuidance,
  isBlockedIp,
  isCommandAllowed,
  readImageFile,
  ReadTracker,
  ReasoningTools,
  RedirectBlockedError,
  renderToolList,
  replaceUnique,
  resolveAndScreen,
  resolveWebSearchAdapter,
  screenedFetch,
  SsrfBlockedError,
  todoItemsToPlanNodes,
  truncateOutput,
  withDefaultGuidance,
  withDescription,
  withName,
  withShellExitGuidance,
  withToolResultGuidance,
} from 'loopzero-sdk-tools'

export type {
  CommandPolicy,
  ContextMatchReason,
  CreateApplyPatchToolOptions,
  CreateBraveWebSearchAdapterOptions,
  CreateCurrentTimeToolOptions,
  CreateEditFileToolOptions,
  CreateGenericHttpSearchAdapterOptions,
  CreateGitDiffToolOptions,
  CreateGitStatusToolOptions,
  CreateGlobToolOptions,
  CreateImageGenerateToolOptions,
  CreateInteractiveShellToolOptions,
  CreateListDirToolOptions,
  CreateReadFileToolOptions,
  CreateRunVitestToolOptions,
  CreateSearchTextToolOptions,
  CreateShellToolOptions,
  CreateTextToSpeechToolOptions,
  CreateViewImageToolOptions,
  CreateWebFetchToolOptions,
  CreateWebSearchToolOptions,
  CreateWriteFileToolOptions,
  EnvContextOptions,
  GeneratedImageData,
  ImageGenerateCallback,
  ImageGenerateResult,
  PlanModeTool,
  PlanModeToolOptions,
  PlanModeToolWithStore,
  PlanNode,
  QuestionTool,
  QuestionToolOptions,
  ReadImageResult,
  RepoMapOptions,
  ResolveAndScreenOptions,
  ResolvedWebSearch,
  ScreenedFetchOptions,
  SessionArtifactStore,
  SessionArtifactStoreOptions,
  SynthesizedAudio,
  TextToSpeechCallback,
  TextToSpeechResult,
  TodoItem,
  TodolistTool,
  ToolGuidanceMap,
  TruncationMode,
  TruncationOptions,
  TruncationResult,
  VitestSummary,
  WebFetchContentExtractor,
  WebFetchExtractFormat,
  WebFetchExtractionErrorCode,
  WebFetchExtractionRequest,
  WebFetchExtractionResult,
  WebFetchExtractMode,
  WebSearchCallback,
  WebSearchProvider,
  WebSearchResult,
} from 'loopzero-sdk-tools'
export {
  createComputerTool,
  readXwdHeader,
  XWD_LIMITS,
  XwdFormatError,
  XwdNotWrittenError,
  xwdToPng,
} from 'loopzero-sdk-tools/computer'
export type { CreateComputerToolOptions, XwdHeader } from 'loopzero-sdk-tools/computer'
export {
  createFirecrawlCrawlTool,
  createFirecrawlScrapeTool,
  FIRECRAWL_MAX_CRAWL_LIMIT,
  FirecrawlApiError,
  isFirecrawlApiError,
} from 'loopzero-sdk-tools/firecrawl'
export type {
  CreateFirecrawlCrawlToolOptions,
  CreateFirecrawlScrapeToolOptions,
  FirecrawlErrorCode,
} from 'loopzero-sdk-tools/firecrawl'
export { createFirecrawlWebSearchAdapter } from 'loopzero-sdk-tools/web-search-adapters'
export type { CreateFirecrawlWebSearchAdapterOptions } from 'loopzero-sdk-tools/web-search-adapters'

// The 24th factory, and the only one implemented on this side of the seam.
//
// The other 23 come from `loopzero-sdk-tools`. This one cannot: it wraps `delegate()`, which is
// framework-owned, so an SDK-side implementation would have the SDK importing the framework and
// invert G1's dependency direction. It is re-exported here so a consumer reaching for an
// agent-facing tool finds one surface and never has to know which package implements what.
export {
  createDelegateTool,
  DelegateToolConfigError,
  type CreateDelegateToolOptions,
  type DelegateRosterEntry,
} from './tools/delegate-tool.js'

// Ready-made skills for a personal assistant, each gated on the program it drives.
export { assistantSkills } from './tools/assistant-skills.js'

// The tool an agent writes a skill for itself with, and the workshop that keeps a skill only once
// its example has passed. It needs `Skill` and a skills folder, which a product owns, so it sits on
// this side of the seam with the other framework-owned tools.
export {
  learnPrompt,
  modelExampleRunner,
  SKILL_WRITE_TOOL,
  skillShelf,
  SkillWorkshop,
  skillWriteTool,
  type AuthoredSkill,
  type ExampleResult,
  type ExampleRunner,
  type SkillDraft,
  type SkillShelf,
  type SkillState,
} from './tools/skill-workshop.js'

// B-386 — the fan-out counterpart: several delegations in one call, answered together. Same side
// of the seam as `createDelegateTool`, for the same reason.
export {
  createDelegateAllTool,
  type CreateDelegateAllToolOptions,
} from './tools/delegate-all-tool.js'

// B-079 + B-080 — the tools through which the agent declares the work it is JUDGED on. They live
// here for the same reason `createDelegateTool` does: an agent-facing tool belongs on the
// agent-facing surface, and a consumer should not have to know which package implements what.
//
// They cannot live SDK-side either, and for a sharper reason than delegate's: the judge that reads
// the decomposition is bound here, so an SDK-side declaration tool would produce a decomposition
// nothing in the SDK consumes.
export {
  createTaskCompleteTool,
  createTaskDeclareTool,
  type TaskRegistry,
  type TaskToolOptions,
} from './tools/task-tools.js'

// One JSON-only model call as a tool (`llm_task`). The call is the embedder's function, so the
// tool carries no model, key or transport of its own.
export {
  createLlmTaskTool,
  type CreateLlmTaskToolOptions,
  type LlmTaskGenerate,
} from './tools/llm-task-tool.js'

// B-396 — scheduled runs: a durable job store, a scheduler over the SDK `Cron`'s public `workflow`
// target, and the three tools through which an owner schedules in a sentence. The SDK `Cron` keeps
// its jobs in a process `Map` and drops each run's text, so delivery, suppression and continuity
// live on this side of the seam, with `run` and `deliver` as ports the host passes.
export {
  createJobStore,
  ScheduleStoreError,
  type JobStore,
  type ScheduledJob,
  type ScheduleTarget,
} from './schedule/job-store.js'
export {
  copyJobs,
  createPostgresJobStore,
  JobCopyError,
  JobCopyUnsupportedError,
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- kept exported so existing imports still compile
  type SqlPool,
} from './schedule/postgres-job-store.js'
export {
  createScheduler,
  type CreateSchedulerOptions,
  type DeliverPort,
  type DeliveryResult,
  type FireOutcome,
  type RunPort,
  type RunResult,
  type Scheduler,
  type ScheduledJobChanges,
  type ScheduledRun,
  type TransientJobOptions,
} from './schedule/scheduler.js'
// OC-105 — `@every` jobs: fixed steps from one second up and self-paced runs that pick their next
// delay, on the scheduler's own timer.
export {
  everyShorthand,
  EVERY_PREFIX,
  AT_PREFIX,
  atShorthand,
  formatScheduleDuration,
  IntervalScheduleError,
  MIN_SCHEDULE_INTERVAL_MS,
  NEXT_RUN_TOKEN,
  parseScheduleDuration,
  readNextRunChoice,
  readRunAt,
  resolvePacedDelay,
  type NextRunChoice,
  type PacedDelay,
  type SchedulePacing,
} from './schedule/interval-schedule.js'
export { createScheduleTools, type CreateScheduleToolsOptions } from './schedule/schedule-tools.js'
export {
  agentRunPort,
  fileTransientJob,
  jobAgentRunPort,
  type JobAgentRunPortOptions,
} from './schedule/run-ports.js'
// A local delivery target (a bounded file read back with `read_schedule_inbox`), and a fixed job's
// schedule written as one configuration line.
export {
  createScheduleInboxTool,
  SCHEDULE_INBOX_LIMIT,
  SCHEDULE_INBOX_PLATFORM,
  SCHEDULE_INBOX_TARGET,
  ScheduleInbox,
  ScheduleInboxError,
  withScheduleInbox,
  type ScheduleInboxErrorCode,
  type ScheduleInboxMessage,
  type ScheduleInboxOptions,
} from './schedule/schedule-inbox.js'
export {
  parseScheduleSpec,
  ScheduleSpecError,
  type ParseScheduleSpecOptions,
  type ScheduleSpec,
} from './schedule/schedule-spec.js'

// Deep research: plan sub-questions, search, read pages and write a report whose every sentence
// cites a passage that really occurs in its source. Search, page reading and the model call are
// ports the host passes, as `llm_task`'s call is.
export {
  DEFAULT_RESEARCH_BUDGET,
  DeepResearchCancelledError,
  DeepResearchConfigError,
  DeepResearchStageError,
  DeepResearchTimeoutError,
  resolveResearchBudget,
  runDeepResearch,
} from './research/deep-research.js'
export { renderResearchMarkdown } from './research/research-report.js'
export type {
  DeepResearchOptions,
  DeepResearchReport,
  ResearchBudget,
  ResearchClaim,
  ResearchGenerate,
  ResearchPage,
  ResearchPassage,
  ResearchProgress,
  ResearchReadSource,
  ResearchSection,
  ResearchSource,
  ResearchStopReason,
  ResearchUsage,
  ResolvedResearchBudget,
} from './research/research-types.js'
export {
  createWebSourceReader,
  htmlToPage,
  ResearchSourceError,
  type CreateWebSourceReaderOptions,
  type PdfTextExtractor,
} from './research/web-source-reader.js'
export {
  createDeepResearchTool,
  type CreateDeepResearchToolOptions,
  type DeepResearchRunOutcome,
} from './research/deep-research-tool.js'
// Deep research as a background job: persisted with the receipts of every call it made, resumed
// after a restart, observed through events, and delivered through the scheduler's deliver port.
export {
  createResearchJobs,
  deliveryText,
  listResearchJobs,
  ResearchJobNotFoundError,
  ResearchJobStateError,
  ResearchJobStoreError,
  type CreateResearchJobsOptions,
  type ResearchJob,
  type ResearchJobDelivery,
  type ResearchJobEvent,
  type ResearchJobProgress,
  type ResearchJobRequest,
  type ResearchJobs,
  type ResearchJobStatus,
} from './research/research-jobs.js'
export {
  createResearchJobTools,
  RESEARCH_JOB_TOOL_NAMES,
  type CreateResearchJobToolsOptions,
  type ResearchJobToolContext,
} from './research/research-job-tools.js'

// Knowledge: people, organizations and projects, the facts about them and the commitments with
// them, each record carrying its origin, in a file store kept like the schedule's.
export {
  COMMITMENT_DIRECTIONS,
  KNOWLEDGE_ENTITY_KINDS,
  KnowledgeConflictError,
  KnowledgeError,
  KnowledgeInputError,
  KnowledgeNotFoundError,
  KnowledgeStoreError,
  type CommitmentDirection,
  type KnowledgeCommitment,
  type KnowledgeEntity,
  type KnowledgeEntityKind,
  type KnowledgeFact,
  type KnowledgeSource,
} from './knowledge/knowledge-types.js'
export {
  createKnowledgeStore,
  type CreateKnowledgeStoreOptions,
  type EntityProfile,
  type EntityRef,
  type KnowledgeStore,
  type KnowledgeTimeline,
  type KnowledgeTimelineEntry,
  type OpenCommitmentFilter,
  type RecordCommitmentInput,
  type RecordedCommitment,
  type RecordedFact,
  type RecordFactInput,
} from './knowledge/knowledge-store.js'
export {
  createKnowledgeTools,
  KNOWLEDGE_TOOL_NAMES,
  type CreateKnowledgeToolsOptions,
  type KnowledgeToolContext,
} from './knowledge/knowledge-tools.js'
export {
  createKnowledgeCheckpoints,
  KnowledgeCheckpointError,
  type CreateKnowledgeCheckpointsOptions,
  type KnowledgeCheckpoint,
  type KnowledgeCheckpoints,
} from './knowledge/knowledge-checkpoints.js'
export {
  createKnowledgeExtractor,
  KnowledgeExtractionError,
  type CreateKnowledgeExtractorOptions,
  type ExtractionMessage,
  type ExtractionSkip,
  type ExtractionSkipReason,
  type KnowledgeExtractionInput,
  type KnowledgeExtractionResult,
  type KnowledgeExtractor,
  type KnowledgeGenerate,
} from './knowledge/knowledge-extractor.js'
// The vault (typed Markdown pages beside the store file), the bounded background scribe, and the
// explorer routes a host mounts (OC-121).
export {
  claimKindOf,
  KNOWLEDGE_CLAIM_KINDS,
  type KnowledgeClaimKind,
} from './knowledge/knowledge-types.js'
export {
  KNOWLEDGE_PAGE_FORMAT,
  KNOWLEDGE_VAULT_DIRECTORY,
  KNOWLEDGE_VAULT_KIND_DIRECTORIES,
  knowledgeVaultPath,
} from './knowledge/knowledge-vault.js'
export {
  createKnowledgeScribe,
  KnowledgeScribeConfigError,
  type CreateKnowledgeScribeOptions,
  type KnowledgeScribe,
  type KnowledgeScribeStatus,
  type ScribeAdmission,
} from './knowledge/knowledge-scribe.js'
export {
  knowledgeRoutes,
  type KnowledgeRouteHandler,
  type KnowledgeRoutesOptions,
} from './knowledge/knowledge-routes.js'
// Beliefs and origins, typed connections, merges, pins, the ontology, hand edits of the vault read
// back, full-text search and automatic recall (OC-121).
export {
  assertionOriginOf,
  KNOWLEDGE_ASSERTION_ORIGINS,
  KnowledgeOntologyError,
  KnowledgeVaultConflictError,
  type KnowledgeAssertionOrigin,
  type KnowledgeFieldValue,
  type KnowledgePin,
  type KnowledgeRelationship,
  type KnowledgeVaultConflictItem,
} from './knowledge/knowledge-types.js'
export type {
  KnowledgeActivityEntry,
  KnowledgeActivityQuery,
  KnowledgeConnection,
  KnowledgeReader,
  KnowledgeRecordVersion,
  KnowledgeVaultConflict,
  KnowledgeWriteOptions,
  MergeInput,
  MergeResult,
  PinInput,
  RecordedRelationship,
  RecordRelationshipInput,
  VaultReconcileReport,
} from './knowledge/knowledge-store.js'
export {
  defaultKnowledgeOntology,
  KNOWLEDGE_ONTOLOGY_FILE,
  KNOWLEDGE_ONTOLOGY_FORMAT,
  loadKnowledgeOntology,
  parseKnowledgeOntology,
  type KnowledgeEntityTypeDefinition,
  type KnowledgeFieldDefinition,
  type KnowledgeOntology,
  type KnowledgeRelationshipDefinition,
} from './knowledge/knowledge-ontology.js'
export { KNOWLEDGE_CONFLICTS_DIRECTORY } from './knowledge/knowledge-vault.js'
export {
  createSharedKnowledge,
  KnowledgeAccessError,
  type CreateSharedKnowledgeOptions,
  type KnowledgeItemKind,
  type KnowledgeRole,
  type SharedKnowledge,
} from './knowledge/knowledge-shared.js'
export {
  createKnowledgeIndex,
  KNOWLEDGE_INDEX_FILE,
  KNOWLEDGE_RECORD_KINDS,
  KnowledgeSearchUnavailableError,
  type CreateKnowledgeIndexOptions,
  type KnowledgeIndex,
  type KnowledgeRecordKind,
  type KnowledgeSearchHit,
  type KnowledgeSearchOptions,
  type KnowledgeSearchResult,
  type SqliteDatabase,
  type SqliteDriver,
  type SqliteStatement,
} from './knowledge/knowledge-index.js'
export {
  createKnowledgeSemanticIndex,
  KnowledgeEmbeddingError,
  type CreateKnowledgeSemanticIndexOptions,
  type KnowledgeSemanticHit,
  type KnowledgeSemanticIndex,
  type KnowledgeSemanticSearchOptions,
  type KnowledgeVectors,
} from './knowledge/knowledge-semantic-index.js'
export {
  createKnowledgeRecallPlugin,
  KNOWLEDGE_RECALL_HEADER,
  knowledgeRecallContext,
  knowledgeStandingIndex,
  type KnowledgeRecall,
  type KnowledgeRecallAudience,
  type KnowledgeRecallDiagnostic,
  type KnowledgeRecallGate,
  type KnowledgeRecallOptions,
} from './knowledge/knowledge-recall.js'
// Document scribes: mail, shared chat channels and meeting notes feed the store, each record
// sourced as what it came from and never recalled as trusted (OC-121).
export {
  KNOWLEDGE_DOCUMENT_SOURCE_KINDS,
  type KnowledgeDocumentOrigin,
  type KnowledgeDocumentSource,
  type KnowledgeDocumentSourceKind,
} from './knowledge/knowledge-types.js'
export {
  isDocumentExtraction,
  type KnowledgeDocument,
  type KnowledgeDocumentExtractionInput,
} from './knowledge/knowledge-extractor.js'
export {
  createKnowledgeChatScribe,
  createMeetingNotesScribe,
  KnowledgeDocumentScribeError,
  knowledgeMailInput,
  MEETING_NOTES_EXTENSIONS,
  type ChatHandOverListener,
  type CreateKnowledgeChatScribeOptions,
  type CreateMeetingNotesScribeOptions,
  type KnowledgeChatMessage,
  type KnowledgeChatScribe,
  type KnowledgeMail,
  type MeetingNotesScan,
  type MeetingNotesScribe,
} from './knowledge/knowledge-document-scribes.js'
// Channel history for the chat scribe: read once at start, bounded, with a cursor per channel.
export {
  createKnowledgeChatHistory,
  slackChannelHistory,
  type ChannelBackfill,
  type ChatHistoryMessage,
  type ChatHistoryPage,
  type ChatHistorySource,
  type CreateKnowledgeChatHistoryOptions,
  type KnowledgeChatHistory,
  type SlackChannelHistoryOptions,
  type SlackHistoryClient,
} from './knowledge/knowledge-chat-history.js'

// `autoreview`: repository changes captured through the session's sandbox and read by a reviewer
// model with no tool and no history. The sandbox and the reviewer are ports the host passes.
export {
  AUTOREVIEW_TOOL,
  AutoReviewError,
  captureReviewChanges,
  createAutoReviewTool,
  parseAutoReviewRequest,
  runAutoReview,
  type AutoReviewCategory,
  type AutoReviewFailure,
  type AutoReviewFinding,
  type AutoReviewMode,
  type AutoReviewModel,
  type AutoReviewPriority,
  type AutoReviewReport,
  type AutoReviewRequest,
  type AutoReviewResult,
  type AutoReviewSandbox,
  type AutoReviewStatus,
  type AutoReviewTarget,
  type CreateAutoReviewToolOptions,
} from './tools/auto-review.js'

// A personal skill library per person, with revisions, and `skill_library` over one person's library.
export {
  createSkillLibrary,
  createSkillLibraryTool,
  mergeSkillLibraryFiles,
  SKILL_LIBRARY_TOOL,
  SkillLibraryError,
  type PersonalSkillLibrary,
  type SkillLibrary,
  type SkillLibraryEntry,
  type SkillLibraryErrorCode,
  type SkillLibraryFile,
  type SkillLibraryReadResult,
  type SkillLibraryReceipt,
} from './tools/skill-library.js'

// Creative skills shipped as skill folders, and the Blobster avatar renderer their scripts call.
export {
  BlobsterDesignError,
  MAX_BLOBSTER_DESIGN_CHARS,
  parseBlobsterDesign,
  renderBlobsterSvg,
  type BlobsterDesign,
  type RenderedBlobster,
} from './creative/blobster.js'
export {
  CREATIVE_SKILL_NAMES,
  CreativeSkillsMissingError,
  creativeSkillsDir,
} from './creative/creative-skills.js'
