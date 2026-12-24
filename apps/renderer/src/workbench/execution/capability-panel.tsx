import type { ReactElement } from 'react'
import type { CapabilityUsage, SkillSummary } from '@workspace/shared/capabilities'
import { Disclosure } from '@workspace/ui/composites/disclosure'

/** Show execution-device usage and local differences using safe metadata, never transcript content. */
export const CapabilityPanel = ({ usage, localSkills }: { usage: CapabilityUsage; localSkills: SkillSummary[] | undefined }): ReactElement => (
  <Disclosure className="min-w-0 rounded border p-3" summary="本次已用技能与工具（执行电脑）">
    {usage.length ? (
      usage.map((actor) => (
        <div key={actor.actorId} className="mt-3 flex min-w-0 flex-col gap-1">
          <p>
            {actor.role} · {actor.actorId.slice(0, 8)}
          </p>
          <p>已用技能：{actor.skills.length ? '' : '尚未加载'}</p>
          {actor.skills.map((skill) => {
            const local = localSkills?.find((entry): boolean => entry.name === skill.name)
            const status = skill.source
              ? '已加载内容快照（来源变化不改写历史）'
              : !localSkills
                ? '本机目录尚未读取'
                : !local
                  ? '本机缺少或已禁用此技能'
                  : local.version !== skill.version || local.hash !== skill.hash
                    ? '本机版本或哈希不同'
                    : !local.available
                      ? '本机不可用'
                      : '本机版本一致'
            return (
              <p key={`${skill.name}:${skill.hash}:${skill.source?.rootId ?? ''}:${skill.source?.path ?? ''}`} className="break-all">
                {skill.name} v{skill.version} · {status}
                <br />
                SHA-256：{skill.hash}
                {skill.source ? (
                  <span className="block">
                    {skill.source.scope === 'workspace' ? '工作区' : '用户'} · {skill.source.path}
                  </span>
                ) : null}
              </p>
            )
          })}
          <p>已用工具：{actor.tools.length ? '' : '尚未调用'}</p>
          {actor.tools.map((tool) => (
            <p key={tool.name} className="break-all">
              {tool.name} v{tool.version} · SHA-256：{tool.hash}
            </p>
          ))}
        </div>
      ))
    ) : (
      <p className="mt-2">尚无已确认的能力使用记录。</p>
    )}
  </Disclosure>
)
