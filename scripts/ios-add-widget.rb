#!/usr/bin/env ruby
# Adds the Skyline Weather widgets to the Xcode project that `npx cap add ios` generates
# (ios/ isn't committed; the workflows run this on every build, after `npx cap sync ios`).
#
# Capacitor has no setting for app extensions, so this edits ios/App/App.xcodeproj with the
# xcodeproj gem (it comes with CocoaPods):
# - a WidgetKit extension target, SkylineWidget, built from ios-widget/Sources plus
#   ios-shared/Sources, embedded in the app's PlugIns folder
# - ios-app/Sources (the SkylineWidget Capacitor plugin and the view controller that
#   registers it) and ios-shared/Sources compiled into the app
# - Main.storyboard pointed at SkylineViewController, so the plugin gets registered
require 'xcodeproj'
require 'json'

root = File.expand_path('..', __dir__)
proj_path = File.join(root, 'ios/App/App.xcodeproj')
abort "No Xcode project at #{proj_path}; run npx cap add ios first" unless File.exist?(proj_path)
project = Xcodeproj::Project.open(proj_path)

if project.targets.any? { |t| t.name == 'SkylineWidget' }
  puts 'Widget target already present.'
  exit 0
end

app = project.targets.find { |t| t.name == 'App' } or abort "Couldn't find the App target"
version = JSON.parse(File.read(File.join(root, 'package.json')))['version']
app_id = JSON.parse(File.read(File.join(root, 'capacitor.config.json')))['appId']

# Groups point at the repo folders relative to ios/App, where the project lives.
def add_group(project, root, name, rel)
  group = project.main_group.new_group(name, "../../#{rel}")
  Dir.glob(File.join(root, rel, '*.swift')).sort.map { |f| group.new_file(File.expand_path(f)) }
end

shared = add_group(project, root, 'SkylineShared', 'ios-shared/Sources')
app_src = add_group(project, root, 'SkylineApp', 'ios-app/Sources')
widget_src = add_group(project, root, 'SkylineWidget', 'ios-widget/Sources')
abort 'No Swift sources found' if shared.empty? || app_src.empty? || widget_src.empty?

# The app: our plugin and the shared store, plus WidgetKit (for reloading the widgets).
app.add_file_references(app_src + shared)
app.add_system_framework('WidgetKit')

# The widget extension.
widget = project.new_target(:app_extension, 'SkylineWidget', :ios, '17.0', project.products_group, :swift)
widget.add_file_references(widget_src + shared)
widget.add_system_framework(%w[WidgetKit SwiftUI])
widget.build_configurations.each do |c|
  c.build_settings.merge!(
    'PRODUCT_BUNDLE_IDENTIFIER' => "#{app_id}.widget",
    'PRODUCT_NAME' => '$(TARGET_NAME)',
    'INFOPLIST_FILE' => '../../ios-widget/Info.plist',
    'GENERATE_INFOPLIST_FILE' => 'NO',
    'CODE_SIGN_ENTITLEMENTS' => '../../ios-widget/widget.entitlements',
    'SWIFT_VERSION' => '5.0',
    'IPHONEOS_DEPLOYMENT_TARGET' => '17.0',
    'TARGETED_DEVICE_FAMILY' => '1,2',
    'SKIP_INSTALL' => 'YES',
    'APPLICATION_EXTENSION_API_ONLY' => 'YES',
    'MARKETING_VERSION' => version,
    'CURRENT_PROJECT_VERSION' => '1',
    'LD_RUNPATH_SEARCH_PATHS' => '$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks',
    'ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME' => '',
    'ASSETCATALOG_COMPILER_WIDGET_BACKGROUND_COLOR_NAME' => ''
  )
end

# The app itself targets iOS 15 (Capacitor's template says 14). iOS 15 has Swift Concurrency built
# in, so Xcode doesn't bundle extra Swift libraries, and App Store Connect requires 15 from April 2027.
app.build_configurations.each { |c| c.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '15.0' }

# Embed it in the app (PlugIns), right after the app's resources and before CocoaPods'
# script phases, which avoids Xcode's "Cycle inside App" error.
app.add_dependency(widget)
embed = app.new_copy_files_build_phase('Embed Foundation Extensions')
embed.symbol_dst_subfolder_spec = :plug_ins
bf = embed.add_file_reference(widget.product_reference, true)
bf.settings = { 'ATTRIBUTES' => ['RemoveHeadersOnCopy'] }
app.build_phases.delete(embed)
at = app.build_phases.index(app.resources_build_phase) || (app.build_phases.length - 1)
app.build_phases.insert(at + 1, embed)

project.save
puts "Added SkylineWidget (#{app_id}.widget, #{version}) to #{proj_path}"

# Point the storyboard at our view controller so the plugin gets registered.
sb = File.join(root, 'ios/App/App/Base.lproj/Main.storyboard')
text = File.read(sb)
from = /customClass="CAPBridgeViewController" customModule="Capacitor"/
abort "Main.storyboard doesn't use CAPBridgeViewController as expected:\n#{text}" unless text =~ from
File.write(sb, text.sub(from, 'customClass="SkylineViewController" customModule="App" customModuleProvider="target"'))
puts 'Main.storyboard now uses SkylineViewController.'

# Push notifications (solar weather alerts): hand the APNs device token to Capacitor's
# PushNotifications plugin. Capacitor's AppDelegate template doesn't forward these.
ad = File.join(root, 'ios/App/App/AppDelegate.swift')
src = File.read(ad)
unless src.include?('capacitorDidRegisterForRemoteNotifications')
  hooks = <<~SWIFT

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }
  SWIFT
  i = src.rindex('}')
  abort "AppDelegate.swift doesn't look as expected:\n#{src}" unless i && src.include?('class AppDelegate')
  File.write(ad, src[0...i] + hooks.gsub(/^/, '    ').sub(/\A\s*\n/, "\n") + "}\n")
  puts 'AppDelegate.swift now forwards the push notification token to Capacitor.'
end
