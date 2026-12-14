'use client'

import * as React from 'react'
import * as ProgressPrimitive from '@radix-ui/react-progress'

import { cn } from '@/shared/utils'

function Progress({
  className,
  value,
  max = 100,
  ...props
}: React.ComponentProps<typeof ProgressPrimitive.Root>) {
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      value={value}
      max={max}
      className={cn(
        'bg-primary/20 relative h-2 w-full overflow-hidden rounded-full',
        className,
      )}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        className={cn(
          'bg-primary h-full rounded-full',
          value == null
            ? 'w-1/3 motion-safe:animate-progress-sweep motion-reduce:translate-x-full'
            : 'w-full transition-transform',
        )}
        style={value == null ? undefined : { transform: `translateX(${100 * value / max - 100}%)` }}
      />
    </ProgressPrimitive.Root>
  )
}

export { Progress }
