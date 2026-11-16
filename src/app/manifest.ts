import type { MetadataRoute } from 'next';
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Finanças do Casal',
    short_name: 'Finanças',
    description: 'Orçamento doméstico privado',
    start_url: '/app',
    scope: '/',
    display: 'standalone',
    lang: 'pt-BR',
    background_color: '#0c0a09',
    theme_color: '#0c0a09',
    icons: [192, 512].map((size) => ({
      src: `/icons/finance-v1-${size}.png`,
      sizes: `${size}x${size}`,
      type: 'image/png',
      purpose: 'any',
    })),
  };
}
