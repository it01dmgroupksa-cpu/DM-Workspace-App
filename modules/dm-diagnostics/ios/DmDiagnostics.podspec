Pod::Spec.new do |s|
  s.name           = 'DmDiagnostics'
  s.version        = '1.0.0'
  s.summary        = 'DM Workspace health checks: MetricKit crash and hang reports for the app error log.'
  s.description    = 'Keeps MetricKit crash and hang diagnostics until JavaScript sends them to the panel, and answers the battery check (nothing to change on iPhone).'
  s.author         = 'DM Workspace'
  s.homepage       = 'https://github.com/it01dmgroupksa-cpu/DM-Workspace-App'
  s.license        = { :type => 'UNLICENSED' }
  s.platforms      = { :ios => '15.1' }
  s.source         = { :git => '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'MetricKit'

  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files = '**/*.{h,m,mm,swift}'
end
