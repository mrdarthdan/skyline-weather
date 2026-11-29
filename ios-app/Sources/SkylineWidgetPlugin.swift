import Foundation
import Capacitor
import WidgetKit

/// The bridge between the web app and the home/lock screen widgets.
/// web/native.js calls `SkylineWidget.save({ json })` after each forecast load or refresh;
/// this writes it into the App Group (SharedStore) and asks iOS to redraw the widgets.
/// Reloads asked for while the app is in the foreground don't count against the widgets'
/// daily refresh budget.
@objc(SkylineWidgetPlugin)
public class SkylineWidgetPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SkylineWidgetPlugin"
    public let jsName = "SkylineWidget"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "reload", returnType: CAPPluginReturnPromise),
    ]

    @objc func save(_ call: CAPPluginCall) {
        guard let json = call.getString("json"), let data = json.data(using: .utf8) else {
            call.reject("Nothing to save")
            return
        }
        guard let group = SharedStore.write(data) else {
            call.reject("This install has no App Group folder, so the widgets can't be updated")
            return
        }
        WidgetCenter.shared.reloadAllTimelines()
        call.resolve(["group": group])
    }

    @objc func reload(_ call: CAPPluginCall) {
        WidgetCenter.shared.reloadAllTimelines()
        call.resolve()
    }
}

/// Capacitor only registers plugins from packages on its own, so the app's storyboard uses
/// this view controller (the workflow points Main.storyboard at it) to register ours.
class SkylineViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(SkylineWidgetPlugin())
    }
}
