# Donostia · Condiciones de mar

Panel móvil con webcams oficiales en directo y capturas cada 15 minutos de las previsiones elegidas.

La web está preparada para GitHub Pages. El flujo de trabajo `.github/workflows/capture.yml` genera las imágenes y las publica directamente en la web, sin guardarlas en el repositorio. Cada ejecución lanza la siguiente a los 15 minutos; si una fuente falla, se mantiene su última captura y la web avisa cuando supera los 45 minutos.
