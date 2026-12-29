import type { ReactElement } from 'react'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import { Link } from 'react-router'
import { hasModelProvider, unavailableModelReason } from './model-readiness.ts'

/** In-place new-task state shown until a usable model and credential are configured. */
export const ModelOnboardingCard = ({ models }: { models: LocalSnapshot['models'] | undefined }): ReactElement => {
  const configured = hasModelProvider(models)
  return (
    <section className="model-setup-panel" aria-labelledby="model-setup-title">
      <h2 id="model-setup-title">{configured ? '模型尚不可用' : '配置模型后开始任务'}</h2>
      <p>{configured ? unavailableModelReason(models) : '连接 OpenAI、Anthropic 或兼容接口。API Key 会以明文保存在本机配置文件中。'}</p>
      <div className="model-setup-actions">
        <Button asChild>
          <Link to="/settings?tab=models">{configured ? '检查模型配置' : '配置模型'}</Link>
        </Button>
      </div>
    </section>
  )
}
