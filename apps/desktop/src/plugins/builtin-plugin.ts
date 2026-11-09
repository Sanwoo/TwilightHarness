import { registerNativeTools } from '../native/native-tools.ts'
import { registerWorkflowTool } from '../workflows/workflow-tool.ts'
import { registerBrowserTools } from '../browser/browser-tools.ts'
import { closeDesktopBrowser } from '../browser/browser-desktop.ts'
import { disposeFilesystemSkills } from '../skills/filesystem-skills.ts'
import { registerWebTools } from '../web/web-tools.ts'
import { registerWorktreeTools } from '../worktrees/worktree-tools.ts'
import {
  SkillRootsSchema,
  parseDto,
  worktreeToolSchemas,
  piToolSchemas,
  webToolSchemas,
  workspaceToolSchemas,
  shellToolSchemas,
  jobToolSchemas,
  type PluginManifest,
  PtcSettingsSchema,
  defaultPtcSettings,
  validatePtcSettings,
} from '@workspace/shared'
import { Type } from 'typebox'

import { registerJobTools } from '../tools/job-tools.ts'
import { registerProcessTools } from '../process/process-tools.ts'
import { registerPtcTool } from '../ptc/ptc-tools.ts'
import { disposePtcHosts } from '../ptc/ptc-host.ts'

import { registerWorkspaceTools } from '../tools/workspace-tools.ts'
import { registerPresentTool } from '../tools/present-tool.ts'
import { registerGoalTools } from '../tools/goal-tools.ts'
import { registerTodoTool } from '../tools/todo-tool.ts'
import { registerPlanModeTool } from '../execution/control/plan-mode.ts'
import { registerBuiltinTools, renderJson } from '../tools/builtin-tools.ts'
import type { HostPluginContext } from './plugin-host.ts'
import { defineTool } from '../tools/tool-registry.ts'

export const manifest: PluginManifest = {
  manifestVersion: 1,
  abiVersion: 1,
  id: 'general',
  version: '1.0.0',
  platforms: ['darwin', 'win32', 'linux'],
  hostEntry: 'plugins/general-host.js',
  clientEntry: 'general/client.js',
  tools: [
    'browser',
    'native',
    ...Object.keys(piToolSchemas),
    ...Object.keys(webToolSchemas),
    ...Object.keys(workspaceToolSchemas),
    ...Object.keys(worktreeToolSchemas),
    ...Object.keys(shellToolSchemas),
    ...Object.keys(jobToolSchemas),
    'run_code',
    'workflow',
    'present',
    'todo_write',
    'exit_plan_mode',
    'get_goal',
    'create_goal',
    'update_goal',
    'inspect_project',
  ],
  skills: ['tool-usage', 'office-xlsx', 'office-pptx', 'office-export-pdf'],
  settings: ['parallel', 'skills', 'ptc', 'browser'],
  resources: ['skills'],
}

/** One built-in module exercises the same activation/disposal contract reserved for approved modules. */
export const activate = (context: HostPluginContext): { dispose: () => Promise<void> } => {
  const release = [
    registerBuiltinTools(context.tools),
    registerBrowserTools(context.tools),
    registerNativeTools(context.tools),
    registerWebTools(context.tools),
    registerWorkspaceTools(context.tools),
    registerWorktreeTools(context.tools),
    registerPresentTool(context.tools),
    registerTodoTool(context.tools),
    registerPlanModeTool(context.tools),
    registerGoalTools(context.tools),
    registerProcessTools(context.tools),
    registerPtcTool(context.tools),
    registerJobTools(context.tools),
    registerWorkflowTool(context.tools),
    context.skills.register('tool-usage'),
    context.skills.register('office-xlsx'),
    context.skills.register('office-pptx'),
    context.skills.register('office-export-pdf'),
    context.tools.register(
      defineTool({
        name: 'inspect_project',
        description: 'Read the current authorized project file inventory without reading file bodies.',
        version: '1.0.0',
        parameters: Type.Object({}, { additionalProperties: false }),
        roles: ['main', 'agent', 'browser'],
        permission: 'file',
        initial: false,
        isConcurrencySafe: (): boolean => true,
        output: {
          schema: Type.Object(
            {
              projectId: Type.String(),
              count: Type.Integer({ minimum: 0 }),
              files: Type.Array(Type.Object({ id: Type.String(), name: Type.String(), bytes: Type.Integer({ minimum: 0 }) }, { additionalProperties: false })),
            },
            { additionalProperties: false },
          ),
          render: renderJson,
          presentation: (_args, value) => ({ renderer: 'general:json', data: value }),
        },
        execute: async (_args, execution) => {
          const files = execution.inputs.list()
          return { projectId: execution.projectId, count: files.length, files }
        },
      }),
    ),
    context.settings.register('skills', {
      schema: SkillRootsSchema,
      read: (resources) => resources.skills.view(),
      write: async (resources, revision, value) => {
        const roots = parseDto(SkillRootsSchema, value)
        roots.forEach((root) => {
          if (root.scope === 'workspace' && !resources.projectSnapshot(root.projectId!)) throw new Error('Skill 工作区不可用')
        })
        return resources.skills.save(revision, roots, () => {
          resources.revision()
        })
      },
    }),
    context.settings.register('browser', {
      schema: Type.Boolean(),
      read: (resources) => ({ revision: resources.executionSettings().revision, value: resources.executionSettings().settings.browserEnabled ?? false }),
      write: async (resources, expectedRevision, value) => {
        const enabled = parseDto(Type.Boolean(), value)
        const saved = await resources.saveExecutionSettings({ ...resources.scope, expectedRevision, settings: { ...resources.executionSettings().settings, browserEnabled: enabled } })
        if (!enabled) await closeDesktopBrowser(resources.scope)
        return { revision: saved.revision, value: saved.settings.browserEnabled ?? false }
      },
    }),
    context.settings.register('parallel', {
      schema: Type.Integer({ minimum: 1, maximum: 32 }),
      read: (resources) => ({ revision: resources.executionSettings().revision, value: resources.executionSettings().settings.maxParallelToolCalls ?? 4 }),
      write: async (resources, expectedRevision, value) => {
        const saved = await resources.saveExecutionSettings({ ...resources.scope, expectedRevision, settings: { ...resources.executionSettings().settings, maxParallelToolCalls: value as number } })
        return { revision: saved.revision, value: saved.settings.maxParallelToolCalls ?? 4 }
      },
    }),
    context.settings.register('ptc', {
      schema: PtcSettingsSchema,
      read: (resources) => ({ revision: resources.executionSettings().revision, value: resources.executionSettings().settings.ptc ?? defaultPtcSettings() }),
      write: async (resources, expectedRevision, value) => {
        const config = parseDto(PtcSettingsSchema, value)
        validatePtcSettings(config)
        const saved = await resources.saveExecutionSettings({ ...resources.scope, expectedRevision, settings: { ...resources.executionSettings().settings, ptc: config } })
        return { revision: saved.revision, value: saved.settings.ptc ?? defaultPtcSettings() }
      },
    }),
    context.resources.register('skills', {
      read: () => {
        const skills = context.skills
        return skills.summaries('main').map((summary) => ({ ...summary, ...skills.read('main', summary.name) }))
      },
    }),
  ]
  return {
    dispose: async (): Promise<void> => {
      release.reverse().forEach((dispose) => dispose())
      await disposeFilesystemSkills()
      await disposePtcHosts()
    },
  }
}
