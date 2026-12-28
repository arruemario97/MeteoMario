// Las capturas y los vídeos no se guardan en git: lo ya publicado se recupera de la propia web.
const siteUrl = process.env.SITE_URL ?? 'https://arruemario97.github.io/MeteoMario/';

// Devuelve null si el archivo no existe y lanza un error si no se pudo comprobar.
export async function fetchPublished(path) {
  const url = new URL(path, siteUrl);
  url.searchParams.set('t', Date.now());
  let lastError;
  for (let tries = 1; tries <= 3; tries += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, tries * 1_000));
    }
  }
  throw new Error(`No se pudo recuperar ${path} de la web publicada: ${lastError.message}`);
}
