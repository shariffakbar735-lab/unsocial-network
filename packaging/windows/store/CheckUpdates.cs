using System;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using Windows.ApplicationModel;
using Windows.Services.Store;

internal class CheckUpdates
{
    [ComImport, Guid("3E68D4BD-7135-4D10-8018-9FB6D9F33FA1"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IInitializeWithWindow
    {
        void Initialize(IntPtr hwnd);
    }

    [MTAThread]
    private static int Main(string[] args)
    {
        try
        {
            var store = StoreContext.GetDefault();
            ((IInitializeWithWindow)(object)store).Initialize(new IntPtr(long.Parse(args[0])));
            var query = store.GetAppAndOptionalStorePackageUpdatesAsync();
            var ready = new ManualResetEventSlim();
            query.Completed = (operation, status) => ready.Set();
            if (!ready.Wait(TimeSpan.FromSeconds(30))) return 1;
            var updates = query.GetResults();
            var family = Package.Current.Id.FamilyName;
            Console.WriteLine(updates.Any(update => update.Package.Id.FamilyName == family) ? "available" : "current");
            return 0;
        }
        catch (Exception)
        {
            return 1;
        }
    }
}
