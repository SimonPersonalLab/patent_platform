'use client'

import { useTheme } from 'next-themes'
import { showNotice } from './toast-surface'
import { Toaster as Sonner, type ToasterProps } from 'sonner'
import { AlertMessage, type AlertTone } from './alert'

function notification(tone: AlertTone) {
  return (message: string, options?: { description?: string }) =>
    showNotice(
      <AlertMessage inline tone={tone} className="max-h-[50dvh] overflow-y-auto pr-11">
        <p>{message}</p>
        {options?.description && <p>{options.description}</p>}
      </AlertMessage>,
      JSON.stringify([tone, message.trim(), options?.description?.trim()]),
    )
}

const toast = {
  error: notification('error'),
  warning: notification('warning'),
  info: notification('info'),
  success: notification('success'),
}

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = 'system' } = useTheme()

  return (
    <Sonner
      theme={theme as ToasterProps['theme']}
      className="toaster group"
      expand
      visibleToasts={Infinity}
      gap={8}
      swipeDirections={[]}
      offset={{ top: 76, right: 24 }}
      mobileOffset={{ top: 72, left: 16, right: 16 }}
      containerAriaLabel="消息提醒"
      style={
        {
          '--normal-bg': 'var(--popover)',
          '--normal-text': 'var(--popover-foreground)',
          '--normal-border': 'var(--border)',
        } as React.CSSProperties
      }
      {...props}
    />
  )
}

export { Toaster, toast }
