import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

export const LEGAL_SUBJECT_NAME = '广州增城奥尔森迪网络科技工作室'
export const DEFAULT_ICP_NUMBER = '粤ICP备2026122136号'

export interface BeianFooterProps {
  className?: string
  /** 可选注入的备案号，默认使用环境配置或已确认的备案号 */
  icpNumber?: string
}

export function BeianFooter({ className, icpNumber }: BeianFooterProps) {
  const currentYear = new Date().getFullYear()
  const activeIcpNumber = icpNumber ?? (process.env.NEXT_PUBLIC_ICP_NUMBER || DEFAULT_ICP_NUMBER)

  return (
    <footer
      data-slot="beian-footer"
      className={cn(
        'flex flex-col items-center justify-center gap-1.5 px-4 text-center text-muted-foreground',
        'text-xs',
        className,
      )}
    >
      <div
        className={cn(
          'flex items-center justify-center gap-2 font-medium text-foreground',
          'text-xs',
        )}
      >
        <span>Edition Loom</span>
        <span aria-hidden="true" className="select-none text-border">
          ·
        </span>
        <span className="font-normal text-muted-foreground">Content Operations Studio</span>
      </div>

      <div
        className={cn(
          'flex flex-wrap items-center justify-center gap-2 text-muted-foreground',
          'text-xs',
        )}
      >
        <span>
          © {currentYear} {LEGAL_SUBJECT_NAME}
        </span>
        <span aria-hidden="true" className="select-none text-border">
          /
        </span>
        {activeIcpNumber ? (
          <a
            href="https://beian.miit.gov.cn"
            target="_blank"
            rel="noreferrer"
            className="transition-colors hover:text-foreground hover:underline underline-offset-4"
          >
            {activeIcpNumber}
          </a>
        ) : (
          <Badge variant="status" title="工信部审核中，尚未正式分配备案编号">
            <BadgeDot tone="warning" />
            <BadgeLabel>工信部 ICP 备案申请中</BadgeLabel>
          </Badge>
        )}
      </div>
    </footer>
  )
}
