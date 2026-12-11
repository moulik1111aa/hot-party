// Prepares the Android project that `npx cap add android` made: adds the room plugin, its
// permissions, and cleartext traffic for the local room address. Run from the repo root.
import { cpSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';

const app = 'android/app/src/main';
const pkgDir = `${app}/java/app/hot/party`;
if (!existsSync('android')) throw new Error('Run `npx cap add android` first');
mkdirSync(pkgDir, { recursive: true });
cpSync('native/android/java/app/hot/party', pkgDir, { recursive: true });

writeFileSync(`${pkgDir}/MainActivity.java`, `package app.hot.party;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(HotPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
`);

let m = readFileSync(`${app}/AndroidManifest.xml`, 'utf8');
const perms = [
  '<uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />',
  '<uses-permission android:name="android.permission.CHANGE_WIFI_STATE" />',
  '<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />',
  '<uses-permission android:name="android.permission.NEARBY_WIFI_DEVICES" android:usesPermissionFlags="neverForLocation" />',
  '<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" android:maxSdkVersion="32" />',
  '<uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" android:maxSdkVersion="32" />',
  '<uses-permission android:name="android.permission.WAKE_LOCK" />',
];
for (const p of perms) {
  const name = p.match(/name="([^"]+)"/)[1];
  if (!m.includes(`"${name}"`)) m = m.replace('</manifest>', `    ${p}\n</manifest>`);
}
// Games are drawn for portrait phones.
if (!m.includes('screenOrientation')) m = m.replace(/<activity(\s)/, '<activity\n            android:screenOrientation="portrait"$1');
if (!m.includes('usesCleartextTraffic')) m = m.replace('<application', '<application\n        android:usesCleartextTraffic="true"');
writeFileSync(`${app}/AndroidManifest.xml`, m);

// App name and a dark launch background.
const strings = `${app}/res/values/strings.xml`;
if (existsSync(strings)) writeFileSync(strings, readFileSync(strings, 'utf8').replace(/<string name="app_name">[^<]*</, '<string name="app_name">Hot<').replace(/<string name="title_activity_main">[^<]*</, '<string name="title_activity_main">Hot<'));
console.log('android project prepared');
