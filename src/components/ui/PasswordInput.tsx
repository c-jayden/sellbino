'use client';

import { type ComponentProps, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from './input-group';

export interface PasswordInputProps extends Omit<ComponentProps<typeof InputGroupInput>, 'type'> {
  wrapperClassName?: string;
  visible?: boolean;
  onToggleVisibility?: () => void;
}

export function PasswordInput({
  wrapperClassName,
  visible,
  onToggleVisibility,
  ...props
}: PasswordInputProps) {
  const [revealed, setRevealed] = useState(false);
  const show = visible ?? revealed;

  return (
    <InputGroup className={wrapperClassName}>
      <InputGroupInput {...props} type={show ? 'text' : 'password'} />
      <InputGroupAddon align="inline-end">
        <InputGroupButton
          type="button"
          size="icon-sm"
          disabled={props.disabled}
          aria-label={show ? '隐藏密码' : '显示密码'}
          aria-pressed={show}
          onClick={onToggleVisibility ?? (() => setRevealed((value) => !value))}
        >
          {show ? <EyeOff /> : <Eye />}
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}
