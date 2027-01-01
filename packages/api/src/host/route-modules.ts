import type { ApiRouteModules } from '../deployments/route-modules.js';
import { ENABLED_OTLP_SIGNALS } from '@provon/observability/ingest/queue';
import { prepareNormalizedTelemetrySpanForWrite } from '@provon/observability/telemetry-span-write';
import { WorkspaceSessionUserResolver } from '../workspace/session-user-resolver.js';
import type { CreateApiHostAssemblyOptions } from './options.js';
import type { ApiHostResources } from './resources.js';
import { TraceBackedToolCallHistoryReader } from '../guard/trace-tool-call-history.js';
import { commitGatewayTelemetryRecords } from '../gateway/telemetry-commit.js';
import { RulesService } from '../rules/rules-service.js';
import { MemoryService } from '../memory/memory-service.js';
import { GatewayMemoryModel } from '../memory/gateway-memory-model.js';
import { MemoryReconciliationExecutor } from '../memory/memory-reconciliation.js';
import { TraceStoreMemoryReconciliationSpanSink } from '../memory/memory-reconciliation-span.js';
import { DrizzleMemoryStore } from '@provon/meta-store/memory/memory-store';
import { DrizzleQuestionStore } from '@provon/meta-store/questions/question-store';
import { DrizzleInboxStore } from '@provon/meta-store/inbox/inbox-store';
import { listProjectMembers } from '@provon/meta-store/workspace/project-settings';
import type { InboxMemberDirectory } from '@provon/inbox/inbox-members';
import { InboxService } from '../inbox/inbox-service.js';
import { QuestionService } from '../questions/question-service.js';
import { createQuestionMemorySource } from '../questions/memory-question-source.js';
import { GatewayQuestionModel } from '../questions/question-model.js';
import { createTaskQuestionResponder } from '../questions/task-questions.js';
import { TaskError, TaskService } from '../tasks/task-service.js';
import { getTaskRunDetailSubject } from '@provon/observability/conversation/detail-subject';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import type { OTelSpan } from '@provon/telemetry-schema';

export function createApiHostRouteModules(
  opts: CreateApiHostAssemblyOptions,
  resources: ApiHostResources,
): ApiRouteModules {
  const {
    observabilityAssembly,
    observability,
    gatewayManagement,
    gatewayRuntime,
    analysisStores,
    guidesService,
    projectActivationStore,
    platformServices,
    cookieSessionAuthResolver,
    userAccessSessionResolver,
    routeAuthResolver,
    operationPolicy,
    workspaceLifecycleHooks,
    dashboardStore,
  } = resources;

  const sessionUserResolver =
    platformServices && cookieSessionAuthResolver
      ? new WorkspaceSessionUserResolver(cookieSessionAuthResolver, userAccessSessionResolver)
      : undefined;
  const orgSessionServices = sessionUserResolver ? { sessionUserResolver } : undefined;
  const gatewayManagementRoutes: NonNullable<ApiRouteModules['gatewayManagement']> = {
    authResolver: routeAuthResolver,
    ...(orgSessionServices ? { sessionServices: orgSessionServices } : {}),
    ...(gatewayManagement.gatewayProjectRuntimeResolver
      ? { projectRuntimeResolver: gatewayManagement.gatewayProjectRuntimeResolver }
      : {}),
    ...(gatewayManagement.gatewayCapabilityMatrixResolver
      ? { capabilityMatrixResolver: gatewayManagement.gatewayCapabilityMatrixResolver }
      : {}),
    ...(gatewayManagement.gatewayProviderKeyManager
      ? { providerKeyManager: gatewayManagement.gatewayProviderKeyManager }
      : {}),
    ...(gatewayManagement.gatewayProviderModelDiscovery
      ? {
          discoverModels: gatewayManagement.gatewayProviderModelDiscovery.discoverByKey,
          enableDiscoveredModels: gatewayManagement.gatewayProviderModelDiscovery.enableModels,
        }
      : {}),
    ...(opts.gatewayBaseUrlPolicy ? { baseUrlPolicy: opts.gatewayBaseUrlPolicy } : {}),
    ...(opts.gatewayProviderRegistry ? { providerRegistry: opts.gatewayProviderRegistry } : {}),
    ...(opts.gatewayConnectionTester ? { testConnection: opts.gatewayConnectionTester } : {}),
  };
  const gatewayProxyRoutes: ApiRouteModules['gatewayProxy'] = gatewayRuntime
    ? {
        ...gatewayRuntime.routes,
        authResolver: routeAuthResolver,
        ...(observabilityAssembly.traceSummaryMaterializationQueue
          ? {
              traceSummaryMaterializationQueue:
                observabilityAssembly.traceSummaryMaterializationQueue,
            }
          : {}),
        ...(projectActivationStore ? { projectActivationStore } : {}),
      }
    : undefined;

  const dashboardQueryService = observability.dashboardQueryService;

  const rulesService = analysisStores.ruleStore
    ? new RulesService(analysisStores.ruleStore)
    : undefined;

  const memoryService = opts.metaDb
    ? new MemoryService(new DrizzleMemoryStore(opts.metaDb as MetaDb))
    : undefined;

  const questionOrganizations = resources.workspaceReadModel?.projectOrganizations;
  const questionMemory =
    memoryService && questionOrganizations
      ? createQuestionMemorySource(memoryService, questionOrganizations)
      : undefined;
  const questionModel =
    resources.modelInvoker && questionOrganizations
      ? new GatewayQuestionModel({
          modelClient: resources.modelInvoker,
          projectOrganizations: questionOrganizations,
        })
      : undefined;
  const memoryReconciler =
    memoryService &&
    analysisStores.ruleStore &&
    observability.conversationEvidenceQueryService &&
    resources.modelInvoker &&
    questionOrganizations
      ? new MemoryReconciliationExecutor({
          ruleStore: analysisStores.ruleStore,
          memoryService,
          evidence: observability.conversationEvidenceQueryService,
          model: new GatewayMemoryModel({
            modelClient: resources.modelInvoker,
            projectOrganizations: questionOrganizations,
          }),
          projectOrganizations: questionOrganizations,
          spanSink: new TraceStoreMemoryReconciliationSpanSink(observability.traceStore),
        })
      : undefined;
  let taskService: TaskService | undefined;
  const inboxStore = opts.metaDb ? new DrizzleInboxStore(opts.metaDb as MetaDb) : undefined;
  const inboxMembers: InboxMemberDirectory | undefined = opts.metaDb
    ? {
        listMembers: async (projectId) =>
          (await listProjectMembers(opts.metaDb as MetaDb, projectId)).map((member) => ({
            userId: member.userId,
            name: member.name,
            email: member.email,
          })),
      }
    : undefined;
  const questionService = opts.metaDb
    ? new QuestionService({
        store: new DrizzleQuestionStore(opts.metaDb as MetaDb),
        ...(questionMemory ? { memory: questionMemory } : {}),
        ...(questionModel ? { model: questionModel } : {}),
        onHumanAnswer: async (question) => {
          const taskStore = analysisStores.taskStore;
          const taskId = question.origin_ref.task_id;
          const taskQuestionId = question.origin_ref.task_question_id;
          if (
            question.origin !== 'task' ||
            !taskId ||
            !taskQuestionId ||
            !question.answer ||
            !taskStore
          ) {
            return;
          }
          const actor = {
            type: question.answered_by_type ?? 'provon',
            id: question.answered_by_id ?? '',
          };
          if (taskService) {
            try {
              // Answering an open task question from the ledger resumes the task
              // like the task route does; the ledger already holds the answer,
              // so skip the write-back to avoid looping.
              await taskService.answerQuestion(
                question.project_id,
                taskId,
                taskQuestionId,
                actor,
                question.answer.text,
                [],
                { notifyQuestionResponder: false },
              );
              return;
            } catch (error) {
              if (!(error instanceof TaskError)) throw error;
            }
          }
          // An already-answered task question keeps only its correction record.
          await taskStore.updateQuestionAnswer({
            projectId: question.project_id,
            taskId,
            questionId: taskQuestionId,
            answer: question.answer.text,
            answeredByType: actor.type,
            answeredById: actor.id,
            answeredAt: question.answered_at ?? Date.now(),
          });
        },
      })
    : undefined;

  const taskQuestionResponder = questionService
    ? createTaskQuestionResponder(questionService)
    : undefined;
  if (analysisStores.taskStore) {
    taskService = new TaskService({
      store: analysisStores.taskStore,
      ...(opts.blobStore ? { blobStore: opts.blobStore } : {}),
      ...(taskQuestionResponder ? { questionResponder: taskQuestionResponder } : {}),
      ...(inboxStore ? { inboxStore } : {}),
      ...(inboxMembers ? { memberDirectory: inboxMembers } : {}),
    });
  }
  const inboxService =
    analysisStores.taskStore && inboxStore && inboxMembers
      ? new InboxService({
          taskStore: analysisStores.taskStore,
          store: inboxStore,
          memberDirectory: inboxMembers,
        })
      : undefined;

  const writeGuardrailModelReviewTrace = async (input: {
    organizationId: string;
    projectId: string;
    traceId: string;
    spans: readonly OTelSpan[];
    startedAtMs: number;
    endedAtMs: number;
  }): Promise<void> => {
    await commitGatewayTelemetryRecords({
      origin: 'internal',
      organizationId: input.organizationId,
      projectId: input.projectId,
      traceId: input.traceId,
      startedAtMs: input.startedAtMs,
      activatedAtMs: input.endedAtMs,
      preparedSpans: input.spans.map(prepareNormalizedTelemetrySpanForWrite),
      meteredSpans: input.spans,
      traceStore: observability.traceStore,
      ...(projectActivationStore ? { projectActivationStore } : {}),
      ...(observabilityAssembly.traceSummaryMaterializationQueue
        ? {
            traceSummaryMaterializationQueue:
              observabilityAssembly.traceSummaryMaterializationQueue,
          }
        : {}),
    });
  };

  // The same conversation evidence port that backs check scheduling;
  // Node (DuckDB) and Cloudflare (Basin) both provide it. Deployments without
  // the query service keep the eval delta-only path.
  const toolCallHistoryReader = observability.conversationEvidenceQueryService
    ? new TraceBackedToolCallHistoryReader(observability.conversationEvidenceQueryService)
    : undefined;

  const toolCallPreOptions = gatewayManagement.gatewayToolCheckPolicySource
    ? {
        settings: gatewayManagement.gatewayToolCheckPolicySource,
        ...(resources.modelInvoker ? { modelClient: resources.modelInvoker } : {}),
        writeModelReviewTrace: writeGuardrailModelReviewTrace,
        ...(toolCallHistoryReader ? { historyReader: toolCallHistoryReader } : {}),
      }
    : undefined;

  const guardRoutes = toolCallPreOptions
    ? {
        authResolver: routeAuthResolver,
        toolCallPre: toolCallPreOptions,
      }
    : undefined;

  return {
    ...(guardRoutes ? { guard: guardRoutes } : {}),
    traces: {
      authResolver: routeAuthResolver,
      traceStore: observability.traceStore,
      summaryQueryService: observability.summaryQueryService,
      ...(opts.blobStore ? { blobStore: opts.blobStore } : {}),
    },
    modelPricing: {
      authResolver: routeAuthResolver,
      ...(orgSessionServices ? { sessionServices: orgSessionServices } : {}),
      ...(gatewayManagement.modelPricingStore
        ? { store: gatewayManagement.modelPricingStore }
        : {}),
    },
    dashboards: {
      authResolver: routeAuthResolver,
      store: dashboardStore,
      queryService: dashboardQueryService,
    },
    telemetry: {
      authResolver: routeAuthResolver,
      logStore: observability.logStore,
      metricStore: observability.metricStore,
    },
    gatewayManagement: gatewayManagementRoutes,
    ...(gatewayProxyRoutes ? { gatewayProxy: gatewayProxyRoutes } : {}),
    ...(analysisStores.actorWorkspaceStore && analysisStores.systemWorkspaceCatalog
      ? {
          workspace: {
            authResolver: routeAuthResolver,
            store: analysisStores.actorWorkspaceStore,
            catalog: analysisStores.systemWorkspaceCatalog,
            operationPolicy,
            workspaceLifecycleHooks,
            ...(platformServices && cookieSessionAuthResolver
              ? {
                  sessionServices: {
                    sessionUserResolver: sessionUserResolver!,
                    workspace: platformServices.workspace,
                    accountSettings: platformServices.accountSettings,
                    organizationManagement: platformServices.organizationManagement,
                    projectApiKeys: platformServices.projectApiKeys,
                    projectConnectors: platformServices.projectConnectors,
                    projectSettings: platformServices.projectSettings,
                    connectorAuthorization: platformServices.connectorAuthorization,
                    github: platformServices.github,
                    auth: platformServices.auth,
                    ...(platformServices.authRateLimiter
                      ? { authRateLimiter: platformServices.authRateLimiter }
                      : {}),
                    gateway: platformServices.gateway,
                    guardrailModelClient: resources.modelInvoker,
                    ...(rulesService ? { rulesService } : {}),
                    connectorStateSecret: platformServices.connectorStateSecret,
                    env: opts.env ?? {},
                  },
                }
              : {}),
            ...(opts.workspaceOrganizationManagement !== undefined
              ? { organizationManagement: opts.workspaceOrganizationManagement }
              : {}),
          },
        }
      : {}),
    ...(guidesService
      ? {
          guides: {
            authResolver: routeAuthResolver,
            ...(orgSessionServices ? { sessionServices: orgSessionServices } : {}),
            guidesService,
          },
        }
      : {}),
    ...(rulesService
      ? {
          rules: {
            authResolver: routeAuthResolver,
            ...(orgSessionServices ? { sessionServices: orgSessionServices } : {}),
            service: rulesService,
          },
        }
      : {}),
    ...(memoryService
      ? {
          memory: {
            authResolver: routeAuthResolver,
            ...(orgSessionServices ? { sessionServices: orgSessionServices } : {}),
            service: memoryService,
            ...(memoryReconciler ? { reconciler: memoryReconciler } : {}),
          },
        }
      : {}),
    ...(analysisStores.taskStore && taskService
      ? {
          tasks: {
            authResolver: routeAuthResolver,
            ...(orgSessionServices && platformServices
              ? {
                  sessionServices: {
                    ...orgSessionServices,
                    projectApiKeys: platformServices.projectApiKeys,
                  },
                }
              : {}),
            store: analysisStores.taskStore,
            ...(opts.blobStore ? { blobStore: opts.blobStore } : {}),
            service: taskService,
            taskRunTraceReader: (projectId, taskRunId, readerOptions) =>
              getTaskRunDetailSubject(
                {
                  summaryQueryService: observability.summaryQueryService,
                  tracePayloadReader: observability.traceStore,
                },
                projectId,
                taskRunId,
                { ...(readerOptions?.signal ? { signal: readerOptions.signal } : {}) },
              ),
          },
        }
      : {}),
    ...(inboxService
      ? {
          inbox: {
            authResolver: routeAuthResolver,
            service: inboxService,
          },
        }
      : {}),
    ...(questionService
      ? {
          questions: {
            authResolver: routeAuthResolver,
            service: questionService,
          },
        }
      : {}),
    ...(analysisStores.playgroundStore &&
    (gatewayRuntime || opts.gatewayExecutionClient) &&
    opts.mcpToolGateway
      ? {
          playground: {
            authResolver: routeAuthResolver,
            executionClient: opts.gatewayExecutionClient ?? gatewayRuntime!.executionClient,
            playgroundStore: analysisStores.playgroundStore,
            mcpToolGateway: opts.mcpToolGateway,
          },
        }
      : {}),
    ...(opts.includeOtlp !== false && opts.blobStore && observabilityAssembly.ingestQueue
      ? {
          otlp: {
            authResolver: routeAuthResolver,
            maxBodyBytes: opts.config.otlp.maxBodyBytes,
            blobStore: opts.blobStore,
            ingestQueue: observabilityAssembly.ingestQueue,
            enabledSignals: ENABLED_OTLP_SIGNALS,
            ...(opts.otlpProtobufDecoders
              ? { otlpProtobufDecoders: opts.otlpProtobufDecoders }
              : {}),
          },
        }
      : {}),
    ...(opts.includeMcpManagement !== false && resources.mcpManagementService
      ? {
          mcpManagement: {
            authResolver: routeAuthResolver,
            service: resources.mcpManagementService,
          },
        }
      : {}),
    ...(opts.includeMcpProxy !== false && opts.mcpToolGateway
      ? {
          mcpProxy: {
            authResolver: routeAuthResolver,
            toolGateway: opts.mcpToolGateway,
          },
        }
      : {}),
  };
}
