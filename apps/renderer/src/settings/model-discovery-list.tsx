/**
 * Module: renderer/settings/model-discovery-list
 * Responsibility: compact list of discovered model ids in the custom provider dialog.
 * Boundary: presentational list over a discovery result; discovery IPC stays in model-discovery.
 */
import type { ReactElement } from 'react'

/** Tag list showing every discovered model id instead of truncating a preview. */
export const DiscoveredModelList = ({ models }: { models: readonly string[] }): ReactElement => (
  <div className="model-discovery-models">
    <ul className="model-discovery-list" aria-label="已发现模型">
      {models.map((model) => (
        <li key={model} className="model-discovery-chip">
          {model}
        </li>
      ))}
    </ul>
  </div>
)
