package lab.cloud;

import android.database.Cursor;
import android.database.MatrixCursor;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract.Document;
import android.provider.DocumentsContract.Root;
import android.provider.DocumentsProvider;
import android.util.Log;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Lab only. Folders that are not on the phone: bytes go through a pipe, as with Drive, and arrive
 * slowly. "Cloud" cannot rename; "Cloud plus" can; "Full cloud" stops after 100 KB.
 */
public class CloudProvider extends DocumentsProvider {
  private static final String[] ROOTS = {"cloud", "plus", "full"};
  private static final String[] ROOT_COLUMNS = {
    Root.COLUMN_ROOT_ID, Root.COLUMN_FLAGS, Root.COLUMN_TITLE, Root.COLUMN_DOCUMENT_ID, Root.COLUMN_ICON
  };
  private static final String[] DOCUMENT_COLUMNS = {
    Document.COLUMN_DOCUMENT_ID, Document.COLUMN_MIME_TYPE, Document.COLUMN_DISPLAY_NAME,
    Document.COLUMN_LAST_MODIFIED, Document.COLUMN_FLAGS, Document.COLUMN_SIZE
  };

  private File file(String id) {
    return new File(getContext().getFilesDir(), id);
  }

  @Override
  public boolean onCreate() {
    for (String root : ROOTS) file(root + "/Work").mkdirs();
    return true;
  }

  @Override
  public Cursor queryRoots(String[] projection) {
    MatrixCursor cursor = new MatrixCursor(projection == null ? ROOT_COLUMNS : projection);
    String[] titles = {"Cloud", "Cloud plus", "Full cloud"};
    for (int i = 0; i < ROOTS.length; i++) {
      cursor.newRow().add(Root.COLUMN_ROOT_ID, ROOTS[i])
        .add(Root.COLUMN_FLAGS, Root.FLAG_SUPPORTS_CREATE | Root.FLAG_SUPPORTS_IS_CHILD)
        .add(Root.COLUMN_TITLE, titles[i]).add(Root.COLUMN_DOCUMENT_ID, ROOTS[i])
        .add(Root.COLUMN_ICON, android.R.drawable.ic_menu_upload);
    }
    return cursor;
  }

  private void add(MatrixCursor cursor, String id) {
    File file = file(id);
    boolean folder = file.isDirectory();
    int flags = folder ? Document.FLAG_DIR_SUPPORTS_CREATE : Document.FLAG_SUPPORTS_WRITE | Document.FLAG_SUPPORTS_DELETE;
    if (!folder && id.startsWith("plus")) flags |= Document.FLAG_SUPPORTS_RENAME;
    cursor.newRow().add(Document.COLUMN_DOCUMENT_ID, id)
      .add(Document.COLUMN_MIME_TYPE, folder ? Document.MIME_TYPE_DIR : type(id))
      .add(Document.COLUMN_DISPLAY_NAME, file.getName())
      .add(Document.COLUMN_LAST_MODIFIED, file.lastModified())
      .add(Document.COLUMN_FLAGS, flags)
      .add(Document.COLUMN_SIZE, null);
  }

  private static String type(String id) {
    String type = android.webkit.MimeTypeMap.getSingleton()
      .getMimeTypeFromExtension(id.substring(id.lastIndexOf('.') + 1).toLowerCase());
    return type == null ? "application/octet-stream" : type;
  }

  @Override
  public String getDocumentType(String id) {
    return file(id).isDirectory() ? Document.MIME_TYPE_DIR : type(id);
  }

  /** What the test set: offline, hang, hang-create, refuse, or nothing. */
  private String mode() {
    try (java.io.BufferedReader in = new java.io.BufferedReader(new java.io.InputStreamReader(
        Runtime.getRuntime().exec("getprop debug.lab.mode").getInputStream()))) {
      String mode = in.readLine();
      return mode == null ? "" : mode.trim();
    } catch (IOException error) {
      return "";
    }
  }

  @Override
  public Cursor queryDocument(String id, String[] projection) throws FileNotFoundException {
    if (mode().equals("offline")) throw new FileNotFoundException("offline: " + id);
    if (mode().equals("hang")) Log.i("LabCloud", "hanging on " + id);
    while (mode().equals("hang")) android.os.SystemClock.sleep(200);
    if (!file(id).exists()) throw new FileNotFoundException(id);
    MatrixCursor cursor = new MatrixCursor(projection == null ? DOCUMENT_COLUMNS : projection);
    add(cursor, id);
    return cursor;
  }

  @Override
  public Cursor queryChildDocuments(String parent, String[] projection, String order) {
    MatrixCursor cursor = new MatrixCursor(projection == null ? DOCUMENT_COLUMNS : projection);
    String[] names = file(parent).list();
    if (names != null) for (String name : names) add(cursor, parent + "/" + name);
    return cursor;
  }

  @Override
  public boolean isChildDocument(String parent, String id) {
    return id.startsWith(parent + "/");
  }

  /** A taken name gets a number. */
  private String free(String parent, String name) {
    String id = parent + "/" + name;
    int dot = name.lastIndexOf('.');
    String stem = dot < 0 ? name : name.substring(0, dot);
    String end = dot < 0 ? "" : name.substring(dot);
    for (int n = 1; file(id).exists(); n++) id = parent + "/" + stem + " (" + n + ")" + end;
    return id;
  }

  @Override
  public String createDocument(String parent, String mime, String name) throws FileNotFoundException {
    if (mode().equals("hang-create")) Log.i("LabCloud", "hanging on a new " + name);
    while (mode().equals("hang-create")) android.os.SystemClock.sleep(200);
    if (mode().equals("refuse")) {
      Log.i("LabCloud", "refused " + name);
      throw new FileNotFoundException("offline: " + name);
    }
    String id = free(parent, name);
    try {
      file(id).createNewFile();
    } catch (IOException error) {
      throw new FileNotFoundException(error.toString());
    }
    Log.i("LabCloud", "created " + id + " as " + mime);
    return id;
  }

  @Override
  public String renameDocument(String id, String name) {
    String next = free(id.substring(0, id.lastIndexOf('/')), name);
    boolean moved = file(id).renameTo(file(next));
    Log.i("LabCloud", "renamed " + id + " to " + next + " " + moved);
    return next;
  }

  @Override
  public void deleteDocument(String id) {
    Log.i("LabCloud", "deleted " + id + " " + file(id).delete());
  }

  @Override
  public ParcelFileDescriptor openDocument(String id, String mode, CancellationSignal signal) throws FileNotFoundException {
    Log.i("LabCloud", "open " + id + " " + mode);
    try {
      ParcelFileDescriptor[] pipe = ParcelFileDescriptor.createReliablePipe();
      boolean write = mode.contains("w");
      FileInputStream stored = write ? null : new FileInputStream(file(id));
      FileOutputStream store = write ? new FileOutputStream(file(id)) : null;
      new Thread(() -> {
        try {
          if (write) receive(id, pipe[0], store);
          else send(stored, pipe[1]);
        } catch (IOException error) {
          Log.i("LabCloud", id + " " + mode + " ended: " + error);
        }
      }).start();
      return write ? pipe[1] : pipe[0];
    } catch (IOException error) {
      throw new FileNotFoundException(error.toString());
    }
  }

  private void receive(String id, ParcelFileDescriptor from, FileOutputStream store) throws IOException {
    long total = 0;
    byte[] bytes = new byte[65536];
    InputStream in = new FileInputStream(from.getFileDescriptor());
    try (OutputStream out = store) {
      for (int read; (read = in.read(bytes)) > 0; ) {
        out.write(bytes, 0, read);
        total += read;
        if (id.startsWith("full") && total > 100_000) {
          from.closeWithError("no room left in the cloud");
          Log.i("LabCloud", id + " is full");
          return;
        }
        // About 20 MB a second.
        android.os.SystemClock.sleep(3);
      }
    }
    from.close();
    Log.i("LabCloud", "stored " + id + " " + total + " bytes");
  }

  private void send(FileInputStream stored, ParcelFileDescriptor to) throws IOException {
    try (InputStream in = stored; OutputStream out = new ParcelFileDescriptor.AutoCloseOutputStream(to)) {
      byte[] bytes = new byte[65536];
      for (int read; (read = in.read(bytes)) > 0; ) out.write(bytes, 0, read);
    }
  }
}
