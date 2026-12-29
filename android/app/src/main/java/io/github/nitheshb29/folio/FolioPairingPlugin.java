package io.github.nitheshb29.folio;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.os.Build;
import android.os.PersistableBundle;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(
    name = "FolioPairing",
    permissions = @Permission(alias = "localNetwork", strings = "android.permission.ACCESS_LOCAL_NETWORK")
)
public class FolioPairingPlugin extends Plugin {

    @PluginMethod
    public void requestLocalNetwork(PluginCall call) {
        if (Build.VERSION.SDK_INT < 37 || getPermissionState("localNetwork") == PermissionState.GRANTED) {
            call.resolve(new JSObject().put("granted", true));
        } else {
            requestPermissionForAlias("localNetwork", call, "localNetworkResult");
        }
    }

    @PermissionCallback
    private void localNetworkResult(PluginCall call) {
        call.resolve(new JSObject().put("granted", getPermissionState("localNetwork") == PermissionState.GRANTED));
    }

    @PluginMethod
    public void copyCode(PluginCall call) {
        String code = call.getString("code");
        if (code == null || !code.matches("[a-f0-9]{48}")) {
            call.reject("Invalid pairing code");
            return;
        }
        ClipboardManager clipboard = getContext().getSystemService(ClipboardManager.class);
        if (clipboard == null) {
            call.reject("Clipboard unavailable");
            return;
        }
        ClipData clip = ClipData.newPlainText("Folio pairing code", code);
        if (Build.VERSION.SDK_INT >= 33) {
            PersistableBundle extras = new PersistableBundle();
            extras.putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true);
            clip.getDescription().setExtras(extras);
        }
        getActivity().runOnUiThread(() -> {
            try {
                clipboard.setPrimaryClip(clip);
                call.resolve();
            } catch (RuntimeException error) {
                call.reject("Clipboard unavailable", error);
            }
        });
    }
}
