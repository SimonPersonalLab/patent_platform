'use client'

import { ToastSlot } from './toast-surface'
import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { CircleAlert, CircleCheck, Info, Loader2, TriangleAlert } from 'lucide-react'

import { cn } from '@/shared/utils'

const alertVariants = cva(
  'relative w-full rounded-lg border px-4 py-3 text-sm grid has-[>svg]:grid-cols-[calc(var(--spacing)*4)_1fr] grid-cols-[0_1fr] has-[>svg]:gap-x-3 gap-y-0.5 items-start [&>svg]:size-4 [&>svg]:translate-y-0.5 [&>svg]:text-current',
  {
    variants: {
      variant: {
        default: 'bg-card text-card-foreground',
        info: 'border-primary/25 bg-primary/5 text-primary',
        success: 'border-emerald-600/30 bg-emerald-500/5 text-emerald-800 dark:text-emerald-300',
        warning: 'border-amber-600/35 bg-amber-500/10 text-amber-900 dark:text-amber-200',
        destructive: 'border-destructive/35 bg-destructive/5 text-destructive',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

function AlertSurface({
  className,
  variant,
  ...props
}: React.ComponentProps<'div'> & VariantProps<typeof alertVariants>) {
  return (
    <div
      data-slot="alert"
      role="alert"
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  )
}

function Alert({ className, variant, ...props }: React.ComponentProps<typeof AlertSurface>) {
  return (
    <ToastSlot>
      <AlertSurface {...props} variant={variant} className={cn(className, 'm-0 w-full max-h-[50dvh] overflow-y-auto pr-11')} />
    </ToastSlot>
  )
}

function AlertTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="alert-title"
      className={cn(
        'col-start-2 line-clamp-1 min-h-4 font-medium tracking-tight',
        className,
      )}
      {...props}
    />
  )
}

function AlertDescription({
  className,
  ...props
}: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        'text-muted-foreground col-start-2 grid justify-items-start gap-1 text-sm [&_p]:leading-relaxed',
        className,
      )}
      {...props}
    />
  )
}

const alertIcons = { info: Info, success: CircleCheck, warning: TriangleAlert, error: CircleAlert }
type AlertTone = keyof typeof alertIcons

/** 普通通知礼貌播报，阻止用户继续操作的错误立即播报。 */
function AlertMessage({
  inline = false,
  tone = 'info',
  heading,
  loading = false,
  children,
  className,
  ...props
}: React.ComponentProps<'div'> & { tone?: AlertTone; heading?: React.ReactNode; loading?: boolean; inline?: boolean }) {
  const Surface = loading || inline ? AlertSurface : Alert
  const Icon = loading ? Loader2 : alertIcons[tone]
  return (
    <Surface
      data-loading={loading || undefined}
      variant={tone === 'error' ? 'destructive' : tone}
      data-tone={tone}
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn('min-w-0 text-left font-normal [overflow-wrap:anywhere]', className)}
      {...props}
    >
      <Icon aria-hidden="true" className={loading ? 'motion-safe:animate-spin' : undefined} />
      {heading && <AlertTitle className="min-w-0 line-clamp-none">{heading}</AlertTitle>}
      <AlertDescription className="block min-w-0 space-y-2 text-current leading-relaxed">
        {children}
      </AlertDescription>
    </Surface>
  )
}

export { Alert, AlertTitle, AlertDescription, AlertMessage, type AlertTone }
