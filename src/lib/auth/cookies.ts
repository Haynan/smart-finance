export function authCookieOptions(origin: string | undefined) {
  return {
    secure: origin ? new URL(origin).protocol === 'https:' : false,
    sameSite: 'lax' as const,
    path: '/',
  };
}
