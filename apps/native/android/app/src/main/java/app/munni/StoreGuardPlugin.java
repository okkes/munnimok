package app.munni;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.database.sqlite.SQLiteDatabase;
import android.net.Uri;
import android.provider.DocumentsContract;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.KeyStore;

/** What the SQLite plugin cannot tell or do about munni's encrypted databases: why there is no key, and the files themselves. */
@CapacitorPlugin(name = "StoreGuard")
public class StoreGuardPlugin extends Plugin {

    // where the SQLite plugin keeps its key, and the key of the phone's key store that locks it
    private static final String PREFS = "sqlite_encrypted_shared_prefs";
    private static final String LOCK = "_androidx_security_master_key_";
    /** what the encrypted preferences keep for themselves: their own two key sets */
    private static final String OWN_ENTRY = "__androidx_security_crypto_encrypted_prefs_";

    private static final String PREFIX = "munni_";
    private static final String SUFFIX = "SQLite.db";
    private static final String[] SIDECARS = { "-journal", "-wal", "-shm" };

    private static boolean lockMissing = false;

    /**
     * Before the SQLite plugin loads: it makes a new lock where it finds none, and from then on a phone whose lock is
     * gone looks like one whose key is damaged. Nothing is deleted here: a key store that does not answer looks the same
     */
    static void look(Context context) {
        lockMissing = false;
        if (!holdsKey(context)) return;
        try {
            KeyStore store = KeyStore.getInstance("AndroidKeyStore");
            store.load(null);
            lockMissing = !store.containsAlias(LOCK);
        } catch (Exception ignored) {
            // a key store that does not answer is no proof of anything
        }
    }

    private static boolean holdsKey(Context context) {
        for (String entry : context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getAll().keySet()) {
            if (!entry.startsWith(OWN_ENTRY)) return true;
        }
        return false;
    }

    /** asked where the SQLite plugin has no key to give: absent, or unreadable */
    @PluginMethod
    public void key(PluginCall call) {
        JSObject result = new JSObject();
        boolean held = holdsKey(getContext());
        result.put("state", held && !lockMissing ? "unreadable" : "absent");
        if (held && lockMissing) result.put("detail", "the key store lost its key");
        call.resolve(result);
    }

    /** whatever the key opened is lost with it. The SQLite plugin reads its preferences once, as it loads: the screen starts again */
    @PluginMethod
    public void dropKey(PluginCall call) {
        try {
            getContext().deleteSharedPreferences(PREFS);
            KeyStore store = KeyStore.getInstance("AndroidKeyStore");
            store.load(null);
            if (store.containsAlias(LOCK)) store.deleteEntry(LOCK);
        } catch (Exception e) {
            call.reject("dropKey: " + e.getMessage());
            return;
        }
        JSObject result = new JSObject();
        result.put("restarts", true);
        call.resolve(result);
        getActivity().runOnUiThread(() -> getActivity().recreate());
    }

    private File file(String name) throws IOException {
        if (name == null || !name.startsWith(PREFIX) || name.contains("/")) throw new IOException("not a database of munni");
        return getContext().getDatabasePath(name + SUFFIX);
    }

    private static File beside(File file, String sidecar) {
        return new File(file.getPath() + sidecar);
    }

    private static void clear(File file) throws IOException {
        SQLiteDatabase.deleteDatabase(file);
        if (file.exists()) throw new IOException("the file stayed");
    }

    /** munni's databases here and the room left. A folder that cannot be read rejects: it must never look like "none" */
    @PluginMethod
    public void files(PluginCall call) {
        File folder = getContext().getDatabasePath(PREFIX).getParentFile();
        JSArray found = new JSArray();
        if (folder != null && folder.exists()) {
            File[] all = folder.listFiles();
            if (all == null) {
                call.reject("files: the folder does not answer");
                return;
            }
            for (File file : all) {
                String name = file.getName();
                if (!name.startsWith(PREFIX) || !name.endsWith(SUFFIX)) continue;
                JSObject one = new JSObject();
                one.put("name", name.substring(0, name.length() - SUFFIX.length()));
                one.put("bytes", file.length());
                one.put("at", file.lastModified());
                found.put(one);
            }
        }
        JSObject result = new JSObject();
        result.put("files", found);
        result.put("free", getContext().getFilesDir().getUsableSpace());
        call.resolve(result);
    }

    private static void pour(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[1 << 16];
        for (int read = in.read(buffer); read >= 0; read = in.read(buffer)) out.write(buffer, 0, read);
    }

    private static void copyFile(File from, File to) throws IOException {
        try (FileInputStream in = new FileInputStream(from); FileOutputStream out = new FileOutputStream(to)) {
            pour(in, out);
            // on the disk before anything counts on it: a copy half written at a power cut is no way back
            out.getFD().sync();
        }
    }

    /** of a closed database, its sidecars with it: after a crash the last word is in there */
    @PluginMethod
    public void copy(PluginCall call) {
        try {
            File from = file(call.getString("from"));
            File to = file(call.getString("to"));
            clear(to);
            for (String sidecar : SIDECARS) {
                if (beside(from, sidecar).exists()) copyFile(beside(from, sidecar), beside(to, sidecar));
            }
            copyFile(from, to);
            call.resolve();
        } catch (IOException e) {
            call.reject("copy: " + e.getMessage());
        }
    }

    @PluginMethod
    public void move(PluginCall call) {
        try {
            File from = file(call.getString("from"));
            File to = file(call.getString("to"));
            if (!from.exists()) throw new IOException("there is no such file");
            clear(to);
            for (String sidecar : SIDECARS) {
                if (beside(from, sidecar).exists() && !beside(from, sidecar).renameTo(beside(to, sidecar))) throw new IOException("refused");
            }
            if (!from.renameTo(to)) throw new IOException("refused");
            call.resolve();
        } catch (IOException e) {
            call.reject("move: " + e.getMessage());
        }
    }

    @PluginMethod
    public void remove(PluginCall call) {
        try {
            clear(file(call.getString("name")));
            call.resolve();
        } catch (IOException e) {
            call.reject("remove: " + e.getMessage());
        }
    }

    /** a file the app just wrote to its cache, into the place the person picks: Android's share sheet offers no such place */
    @PluginMethod
    public void saveAs(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/octet-stream");
        intent.putExtra(Intent.EXTRA_TITLE, call.getString("name"));
        startActivityForResult(call, intent, "placePicked");
    }

    @ActivityCallback
    private void placePicked(PluginCall call, ActivityResult picked) {
        if (call == null) return;
        Intent data = picked.getData();
        Uri place = picked.getResultCode() == Activity.RESULT_OK && data != null ? data.getData() : null;
        if (place == null) {
            saved(call, false);
            return;
        }
        // a large file would hold up the screen
        execute(() -> {
            try (InputStream in = new FileInputStream(cached(call.getString("uri"))); OutputStream out = opened(place)) {
                pour(in, out);
            } catch (Exception e) {
                forget(place);
                call.reject("saveAs: " + e.getMessage());
                return;
            }
            saved(call, true);
        });
    }

    private static void saved(PluginCall call, boolean saved) {
        JSObject result = new JSObject();
        result.put("saved", saved);
        call.resolve(result);
    }

    private File cached(String uri) throws IOException {
        String path = uri == null ? null : Uri.parse(uri).getPath();
        if (path == null) throw new IOException("no file");
        File file = new File(path).getCanonicalFile();
        if (!file.getPath().startsWith(getContext().getCacheDir().getCanonicalPath() + File.separator)) throw new IOException("not a file of the cache");
        return file;
    }

    private OutputStream opened(Uri place) throws IOException {
        OutputStream out = getContext().getContentResolver().openOutputStream(place);
        if (out == null) throw new IOException("the place does not answer");
        return out;
    }

    /** half a backup that looks like a whole one is worse than none */
    private void forget(Uri place) {
        try {
            DocumentsContract.deleteDocument(getContext().getContentResolver(), place);
        } catch (Exception ignored) {
            // a place that takes no deletes keeps it; the caller is told that it failed
        }
    }
}
