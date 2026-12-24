import { Fragment, type ReactElement } from 'react'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@workspace/ui/components/breadcrumb'

export interface SettingsBreadcrumbItem {
  label: string
  onClick?: () => void
}

/** Hierarchical detail-page path; parent segments navigate back and the final segment is the current page. */
export const SettingsBreadcrumb = ({ items }: { items: readonly SettingsBreadcrumbItem[] }): ReactElement => (
  <Breadcrumb className="settings-breadcrumb">
    <BreadcrumbList>
      {items.map((item, index): ReactElement => {
        const current = index === items.length - 1
        return (
          <Fragment key={`${item.label}-${index}`}>
            {index > 0 ? <BreadcrumbSeparator /> : null}
            <BreadcrumbItem>
              {current ? (
                <BreadcrumbPage>{item.label}</BreadcrumbPage>
              ) : item.onClick ? (
                <BreadcrumbLink asChild>
                  <button type="button" onClick={item.onClick}>
                    {item.label}
                  </button>
                </BreadcrumbLink>
              ) : (
                <span>{item.label}</span>
              )}
            </BreadcrumbItem>
          </Fragment>
        )
      })}
    </BreadcrumbList>
  </Breadcrumb>
)
