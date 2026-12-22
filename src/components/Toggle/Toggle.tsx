import { useState } from 'react'
import type { ButtonHTMLAttributes, MouseEvent } from 'react'
import './Toggle.css'

export interface ToggleProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  checked?: boolean
  defaultChecked?: boolean
  onCheckedChange?: (checked: boolean) => void
}

export default function Toggle({
  checked,
  defaultChecked = false,
  disabled = false,
  className,
  onClick,
  onCheckedChange,
  type = 'button',
  'aria-label': ariaLabel,
  ...rest
}: ToggleProps) {
  const [uncontrolledChecked, setUncontrolledChecked] = useState(defaultChecked)
  const isControlled = checked !== undefined
  const isChecked = isControlled ? checked : uncontrolledChecked

  function handleClick(event: MouseEvent<HTMLButtonElement>) {
    onClick?.(event)
    if (disabled || event.defaultPrevented) return

    const nextChecked = !isChecked
    if (!isControlled) setUncontrolledChecked(nextChecked)
    onCheckedChange?.(nextChecked)
  }

  return (
    <button
      {...rest}
      type={type}
      role="switch"
      aria-label={ariaLabel ?? 'Toggle switch'}
      aria-checked={isChecked}
      disabled={disabled}
      className={['ds-toggle', className].filter(Boolean).join(' ')}
      onClick={handleClick}
    />
  )
}
