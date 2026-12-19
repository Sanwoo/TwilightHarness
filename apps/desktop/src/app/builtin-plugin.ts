import { defaultPtcSettings, jobToolSchemas, PtcSettingsSchema, shellToolSchemas, SkillRootsSchema, validatePtcSettings, webToolSchemas, type PluginManifest } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'

import { workspaceToolSchemas } from '@workspace/shared/resources'
import { worktreeToolSchemas } from '@workspace/shared/sessions'
import { piToolSchemas } from '@workspace/shared/tasks'
import { Type } from 'typebox'
import { closeDesktopBrowser } from '../capabilities/browser/browser-desktop.ts'
import { registerBrowserTools } from '../capabilities/browser/browser-tools.ts'
import { moduleResources } from '../platform/resources/packaged-resources.ts'
import { registerNativeTools } from '../capabilities/native/native-tools.ts'
import { disposeFilesystemSkills } from '../extensions/skills/filesystem-skills.ts'
import { registerWebTools } from '../capabilities/web/web-tools.ts'
import { registerWorkflowTool } from '../automation/workflows/workflow-tool.ts'
import { registerWorktreeTools } from '../capabilities/worktrees/worktree-tools.ts'

import { registerProcessTools } from '../platform/process/process-tools.ts'
import { disposePtcHosts } from '../execution/ptc/ptc-host.ts'
import { registerPtcTool } from '../execution/ptc/ptc-tools.ts'
import { registerJobTools } from '../automation/jobs/job-tools.ts'

import { registerPlanModeTool } from '../execution/control/plan-mode.ts'
import { registerBuiltinTools, renderJson } from '../execution/tools/builtin-tools.ts'
import { registerGoalTools } from '../automation/goals/goal-tools.ts'
import { registerPresentTool } from '../resources/present-tool.ts'
import { registerTodoTool } from '../execution/tools/todo-tool.ts'
import { defineTool } from '../execution/tools/tool-registry.ts'
import { registerWorkspaceTools } from '../resources/workspace/workspace-tools.ts'
import type { HostPluginContext } from '../extensions/plugins/plugin-host.ts'

export const manifest: PluginManifest = {
  manifestVersion: 1,
  abiVersion: 1,
  id: 'general',
  version: '1.0.0',
  platforms: ['darwin', 'win32', 'linux'],
  hostEntry: moduleResources.plugin.file,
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

/** Register the built-in tool surfaces owned by the general module. */
const registerBuiltinToolSurface = (context: HostPluginContext): (() => void)[] => [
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
]

/** Register the built-in skills shipped with the general module. */
const registerBuiltinSkills = (context: HostPluginContext): (() => void)[] => [
  context.skills.register('tool-usage'),
  context.skills.register('office-xlsx'),
  context.skills.register('office-pptx'),
  context.skills.register('office-export-pdf'),
]

/** Register the project inventory tool without reading file bodies. */
const registerInspectProjectTool = (context: HostPluginContext): (() => void) =>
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
  )

/** Register built-in execution settings with their confirmation and persistence rules. */
const registerBuiltinSettings = (context: HostPluginContext): (() => void)[] => [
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
]

/** Register the built-in skill catalog resource. */
const registerBuiltinSkillsResource = (context: HostPluginContext): (() => void) =>
  context.resources.register('skills', {
    read: () => {
      const skills = context.skills
      return skills.summaries('main').map((summary) => ({ ...summary, ...skills.read('main', summary.name) }))
    },
  })

/** One built-in module exercises the same activation/disposal contract reserved for approved modules. */
export const activate = (context: HostPluginContext): { dispose: () => Promise<void> } => {
  const release = [
    ...registerBuiltinToolSurface(context),
    ...registerBuiltinSkills(context),
    registerInspectProjectTool(context),
    ...registerBuiltinSettings(context),
    registerBuiltinSkillsResource(context),
  ]
  return {
    dispose: async (): Promise<void> => {
      release.reverse().forEach((dispose) => dispose())
      await disposeFilesystemSkills()
      await disposePtcHosts()
    },
  }
}
