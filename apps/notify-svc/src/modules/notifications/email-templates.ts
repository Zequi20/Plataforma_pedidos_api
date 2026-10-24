import type { EmailMessage } from './email-provider';

interface PasswordResetEmailInput {
  to: string;
  code: string;
  expiresAt: string;
  now?: Date;
}

export const buildPasswordResetEmail = ({
  to,
  code,
  expiresAt,
  now = new Date(),
}: PasswordResetEmailInput): EmailMessage => {
  const minutes = Math.max(1, Math.round((new Date(expiresAt).getTime() - now.getTime()) / 60_000));

  return {
    to,
    subject: `${code} es tu código para restablecer la contraseña`,
    text: [
      `Tu código para restablecer la contraseña es: ${code}`,
      '',
      `Ingrésalo en la pantalla donde lo pediste. Vence en ${minutes} minutos y solo sirve una vez.`,
      'Si no pediste cambiar tu contraseña, ignora este mensaje: tu cuenta sigue segura.',
    ].join('\n'),
    html: [
      '<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#1f1f1f">',
      '<p>Tu código para restablecer la contraseña es:</p>',
      `<p style="font-size:32px;font-weight:bold;letter-spacing:6px;margin:16px 0">${code}</p>`,
      `<p>Ingrésalo en la pantalla donde lo pediste. Vence en ${minutes} minutos y solo sirve una vez.</p>`,
      '<p style="color:#5f6368;font-size:14px">Si no pediste cambiar tu contraseña, ignora este mensaje: tu cuenta sigue segura.</p>',
      '</div>',
    ].join(''),
  };
};
