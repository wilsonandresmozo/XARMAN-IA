# XARMAN Remoto para Android (APK)

App Android nativa mínima que envuelve la PWA remota de XARMAN:

- Busca el PC en la red local por **UDP broadcast** (puerto `4768`, mensaje `XARMAN_DISCOVER_V1`).
  Si la red bloquea el broadcast, prueba la misma subred `/24` del teléfono contra el puerto HTTPS `4767`.
- Guarda el **token de emparejamiento** dentro de la app (`SharedPreferences`) y abre la WebView
  con `https://IP:4767/m?remote_token=...`, así que al abrir la app ya queda conectada aunque
  el PC cambie de IP en la red local.
- La primera vez muestra la pantalla de emparejamiento de la PWA (código de 6 dígitos del PC) y
  guarda el token vía el puente JavaScript `XarmanNative`.
- **Grabación nativa**: `XarmanNative.startRecording()` / `stopRecording()` graban con
  `AudioRecord` (16 kHz mono PCM16 → WAV base64) y `cancelRecording()` cancela; la WebView
  usa este puente en lugar de `getUserMedia` cuando existe (`MainActivity` v1.2+).
- Acepta el certificado HTTPS local solo para direcciones privadas (`10.x`, `192.168.x`,
  `172.16-31.x`, `.local`) y concede permiso de micrófono a la WebView. La CA pública del PC
  (`%APPDATA%\Xarman\remote-tls\ca-cert.pem`) se incluye como `res/raw/xarman_ca.crt` y se
  declara en `res/xml/network_security_config.xml` para que la WebView valide el HTTPS local
  sin error de certificado (necesario para que el micrófono funcione). Si la CA del PC cambia,
  copia el nuevo PEM y recompila. El permiso de micrófono se pide al tocar «Hablar»
  (`WebChromeClient.onPermissionRequest`).

## Compilar

Requisitos: JDK 17 y Android SDK (platform `android-34`, build-tools `34.0.0`).

```powershell
# Con JAVA_HOME y ANDROID_SDK_ROOT definidos
aapt2 compile --dir res -o res.zip
aapt2 link -o base.apk -I "$env:ANDROID_SDK_ROOT\platforms\android-34\android.jar" `
  --manifest AndroidManifest.xml -R res.zip --min-sdk-version 26 --target-sdk-version 34 `
  --version-code 1 --version-name 1.0
javac -encoding UTF-8 -source 8 -target 8 -classpath "$env:ANDROID_SDK_ROOT\platforms\android-34\android.jar" `
  -d classes java\ai\xarman\remote\MainActivity.java
d8 --lib "$env:ANDROID_SDK_ROOT\platforms\android-34\android.jar" --min-api 26 --output dexout classes\ai\xarman\remote\*.class
jar --update --file base.apk -C dexout classes.dex
zipalign -f -p 4 base.apk aligned.apk
apksigner sign --ks "$env:APPDATA\Xarman\android-signing\xarman-release.jks" `
  --ks-key-alias xarman --ks-pass pass:xarmanremote2026 --key-pass pass:xarmanremote2026 `
  --out XARMAN-Remoto.apk aligned.apk
```

El APK resultante se copia a `%APPDATA%\Xarman\remote-app\XARMAN-Remoto.apk` y el servidor
remoto lo sirve en `http://IP_DEL_PC:4766/remote/xarman.apk` (también `/remote/app.apk`).
El keystore de firma vive en `%APPDATA%\Xarman\android-signing\xarman-release.jks`; consérvalo
para poder firmar actualizaciones de la app.
