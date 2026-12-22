import type { HTMLAttributes } from 'react'
import './Badge.css'

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: 'default' | 'success' | 'warning' | 'error'
}

export default function Badge({
  variant = 'default',
  className,
  ...rest
}: BadgeProps) {
  const classes = ['ds-badge', `ds-badge--${variant}`, className]
    .filter(Boolean)
    .join(' ')

  return <span {...rest} className={classes} />
}
