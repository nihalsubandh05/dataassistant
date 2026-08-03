import type { ButtonHTMLAttributes, ReactNode } from 'react';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
  children: ReactNode;
}

/** The one button in the app. Wraps the shared button classes with typed props. */
export function Button({ variant = 'ghost', size = 'md', className, type = 'button', children, ...rest }: ButtonProps) {
  const parts = [variant === 'primary' ? 'btn-primary' : 'btn-ghost'];
  if (variant === 'danger') parts.push('btn-ghost--danger');
  if (size === 'sm') parts.push(variant === 'primary' ? 'btn-primary--sm' : 'btn-ghost--sm');
  if (className) parts.push(className);
  return (
    <button type={type} className={parts.join(' ')} {...rest}>
      {children}
    </button>
  );
}
