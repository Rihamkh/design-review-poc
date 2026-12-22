import type { ButtonHTMLAttributes } from 'react'
import './Button.css'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary'
}

export default function Button({
  variant = 'primary',
  type = 'button',
  className,
  ...rest
}: ButtonProps) {
  const classes = ['ds-button', `ds-button--${variant}`, className]
    .filter(Boolean)
    .join(' ')

  return <button {...rest} type={type} className={classes} />
}
