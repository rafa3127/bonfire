# 🔥 Servidor de Valheim — Guía para Loyo

Esta guía es para que **prendas el servidor de Valheim en tu PC** y todos nos conectemos.
El servidor corre dentro de **Docker** (una "caja" aislada); tú solo lo prendes y lo apagas
con un comando. El mundo se guarda solo y sobrevive a los apagados.

> **Idea en una frase:** tu PC es el "anfitrión". Cuando la prendes, el servidor está vivo;
> cuando la apagas, se guarda el mundo y se duerme. No hay nada automático — el control es tuyo.

---

## 1. Qué necesitas instalar (una sola vez)

| Herramienta | Para qué | Notas |
|---|---|---|
| **Docker Desktop** | Corre el servidor de Valheim | Windows: instálalo con el **backend de WSL2** (te lo pide en el instalador). Déjalo abierto y corriendo antes de prender. |
| **Node.js 24** | Corre la CLI de Bonfire (el "interruptor") | Descárgalo de nodejs.org (versión 24). |
| **pnpm** | Instala las dependencias del proyecto | Tras instalar Node: abre una terminal y corre `corepack enable pnpm`. |
| **Git** | Para clonar el repo | Descárgalo de git-scm.com si no lo tienes. |
| **El repositorio Bonfire** | Contiene la CLI (el "interruptor") | Lo clonas de GitHub (ver abajo). Sí, necesitas el repo: el servidor corre en Docker, pero quien lo prende/apaga es la CLI que vive en el repo. |

### Recursos de la PC
- **RAM:** Valheim necesita ~2–4 GB libres para el servidor. Con 8 GB en la PC vas bien; 16 GB, de sobra.
- **Recomendado en Windows** — crea/edita el archivo `C:\Users\TU_USUARIO\.wslconfig` con:
  ```ini
  [wsl2]
  memory=8GB
  networkingMode=mirrored
  ```
  `networkingMode=mirrored` hace que los puertos UDP del juego lleguen bien a tu PC (importante para
  que los demás te encuentren). Tras editarlo, reinicia Docker Desktop (o corre `wsl --shutdown`).

---

## 2. Clonar el repo y preparar el proyecto (una sola vez)

**Repositorio en GitHub:** https://github.com/rafa3127/bonfire

Clona el repo y **cámbiate a la rama `feat/game-valheim`** (ahí vive la app de Valheim; todavía no
está en `main`):

```bash
git clone https://github.com/rafa3127/bonfire.git
cd bonfire
git checkout feat/game-valheim
```

> Si tienes SSH configurado en GitHub puedes usar `git clone git@github.com:rafa3127/bonfire.git`.

Ahora, **dentro de la carpeta `bonfire`**, instala y compila:

```bash
corepack enable pnpm     # habilita pnpm (si no lo hiciste ya)
pnpm install             # instala dependencias
pnpm -r build            # compila todo
```

Luego crea tu configuración a partir del ejemplo:

```bash
# copia el archivo de configuración de ejemplo a uno real (que no se sube a git)
cp apps/valheim-local/.env.example apps/valheim-local/.env
```

Abre `apps/valheim-local/.env` en un editor y, **como mínimo, cambia la contraseña**:

```ini
SERVER_PASSWORD=ponunacontraseña   # mínimo 5 caracteres
SERVER_NAME=El server de los panas
WORLD_NAME=BonfireWorld
CROSSPLAY=true
```

> El archivo `.env.example` tiene **todas** las opciones comentadas (nombre, mundo, puertos, backups,
> actualizaciones automáticas, etc.) por si algún día queremos cambiar algo. Ábrelo y léelo con calma.

---

## 3. Prender, apagar, ver estado

Todos los comandos se corren desde la raíz del repo. El patrón es:

```bash
node --env-file=apps/valheim-local/.env apps/valheim-local/dist/main.js <comando>
```

| Comando | Qué hace |
|---|---|
| `kindle`  | **Prende** el servidor (lo crea la primera vez y lo enciende). |
| `rest`    | **Apaga** el servidor de forma limpia: **guarda el mundo** y lo detiene. El mundo se conserva. |
| `status`  | Dice si está prendido y en qué dirección conectarse. |
| `destroy` | **Borra** el servidor y su mundo por completo. ⚠️ Irreversible — solo para empezar de cero. |

Ejemplos:

```bash
# Prender
node --env-file=apps/valheim-local/.env apps/valheim-local/dist/main.js kindle

# Ver estado
node --env-file=apps/valheim-local/.env apps/valheim-local/dist/main.js status

# Apagar (guarda el mundo)
node --env-file=apps/valheim-local/.env apps/valheim-local/dist/main.js rest
```

> **La PRIMERA vez que prendes tarda varios minutos**: el servidor se descarga solo (SteamCMD, ~1–2 GB).
> Es normal. Puedes ver el progreso con:
> ```bash
> docker logs -f valheim
> ```
> Cuando en los logs veas algo como *"Game server connected"* / *"Session ... registered"*, ya está listo.
> Las siguientes veces prende en segundos.

---

## 4. ⭐ ¿Cómo nos conectamos los demás? (los puertos)

Esta es tu pregunta clave. La respuesta corta: **depende de dónde estén los que juegan.** Hay 4
caminos, de más fácil a más laborioso. Te recomiendo el **A (crossplay)**.

### Contexto rápido — ¿qué abre Docker y qué no?
Cuando prendes, **Docker YA abre los puertos del juego en TU PC** (UDP `2456` para el juego y `2457`
para las consultas de Steam). Eso lo hace automático el servidor — no tienes que configurarlo.

**PERO** Docker solo controla *tu PC*. Entre tu PC e internet está tu **router**, que por seguridad
**bloquea** conexiones entrantes de fuera. Ese salto **no se puede abrir "desde Docker"** — el router
es otra capa. Por eso, para que amigos de *fuera de tu casa* entren, hay que resolver ese salto. Los
caminos:

### Opción A — Crossplay con código (RECOMENDADO, cero configuración de router) ✅
Con `CROSSPLAY=true` (ya viene así por defecto), Valheim usa la red de Xbox/PlayFab como
intermediario. **No hay que abrir ningún puerto en el router.** Funciona aunque tu internet sea de
los que no dejan abrir puertos (CGNAT).

Cómo unirse:
1. Prende el servidor y espera a que cargue el mundo.
2. Saca el **código de unión (join code)**. Aparece en los logs:
   ```bash
   docker logs valheim | grep -i "join code"
   ```
   (También lo puedes ver tú entrando al server desde tu juego y mirando el código en la pestaña de
   unirse por código.)
3. Pásanos el código. En Valheim: **Unirse → Unirse con código** → pegas el código → contraseña.

### Opción B — Todos en la misma red (misma casa/WiFi) 🏠
Si juegan en la misma red que tu PC, no hay que abrir nada:
- Los demás entran a **`LA-IP-LOCAL-DE-TU-PC:2456`** (ej. `192.168.1.50:2456`) en *Unirse por IP*.
- Tu IP local la ves con `ipconfig` (Windows) → "Dirección IPv4".

### Opción C — Por internet, conexión directa (port-forwarding en el router) 🌐
Si NO quieres crossplay y quieren conexión directa desde internet, hay que **abrir los puertos en el
router** (esto es lo que Docker no puede hacer por ti):
1. Entra a la config de tu router (normalmente `192.168.1.1` en el navegador).
2. Busca **"Port Forwarding" / "Redirección de puertos" / "NAT"**.
3. Crea una regla: **UDP `2456`–`2457`** → apuntando a la **IP local de tu PC**.
4. Los demás entran a **`TU-IP-PÚBLICA:2456`** (tu IP pública la ves en https://www.whatismyip.com).
5. En Windows, si el Firewall pregunta, **permite** a Docker/Valheim en redes privadas.

> Nota: si tu proveedor de internet usa **CGNAT** (común en algunos planes), el port-forwarding no
> funcionará aunque lo configures. En ese caso usa la Opción A o D.

### Opción D — VPN entre amigos (fácil y sin tocar el router) 🔒
Instalan todos una VPN tipo **Tailscale**, **ZeroTier** o **Radmin VPN**. Eso crea una "red local
virtual" entre las PCs. Luego se conectan a la **IP que te da la VPN** + `:2456`, como si estuvieran
en tu misma casa. No hay que abrir puertos y es más seguro.

### Resumen
| Quiénes juegan | Mejor opción |
|---|---|
| Amigos por internet, sin complicarse | **A — Crossplay (código)** |
| Todos en la misma casa/WiFi | **B — IP local** |
| Por internet, conexión directa | **C — Port-forward** (o **D — VPN**) |
| Tu internet es CGNAT / no deja abrir puertos | **A** o **D** |

---

## 5. ¿Dónde se guarda el mundo?

- El mundo, las configs y los backups viven en un **volumen de Docker** llamado `valheim-saves`.
- Sobrevive a `rest` y a `kindle` (apagar/prender). **Solo `destroy` lo borra.**
- Valheim guarda solo cada cierto tiempo **y** cuando apagas con `rest` (por eso apaga siempre con
  `rest`, no cerrando Docker a lo bruto).
- Hay backups automáticos dentro del volumen (opción `BACKUPS=true`).

---

## 6. Problemas comunes

| Síntoma | Solución |
|---|---|
| "La primera vez no arranca / tarda mucho" | Es la descarga inicial (SteamCMD). Mira `docker logs -f valheim` y espera unos minutos. |
| "No me aparece el servidor en la lista" | Por defecto es privado (`SERVER_PUBLIC=false`). Únanse por código (A) o IP (B). O pon `SERVER_PUBLIC=true`. |
| "Los de fuera no entran" | Es el router (Opción C) o usen crossplay (A) / VPN (D). Docker abre los puertos en tu PC, no en el router. |
| "Docker no responde" | Abre Docker Desktop y espera a que diga *Running*. Luego reintenta. |
| "Cambié la versión y no puedo entrar" | Valheim se actualizó. Corre `rest` y luego `kindle` para bajar la última versión. |
| Ver qué está pasando | `docker logs -f valheim` |

---

## 7. Rutina típica de una noche de juego

```bash
# 1. Abre Docker Desktop (espera a "Running")
# 2. Prende:
node --env-file=apps/valheim-local/.env apps/valheim-local/dist/main.js kindle
# 3. Saca el código de unión y pásalo al grupo:
docker logs valheim | grep -i "join code"
# 4. A jugar 🎮
# 5. Al terminar, apaga guardando el mundo:
node --env-file=apps/valheim-local/.env apps/valheim-local/dist/main.js rest
```

¡Listo! Cualquier duda, me dices. — 🔥
