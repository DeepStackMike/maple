import { NativeSelect, NativeSelectOption } from "@maple/ui/components/ui/native-select"
import { LayersIcon } from "@maple/ui/components/icons"
import { useLocalEnvironments } from "../hooks/use-local-environments"
import { useEnvironment } from "../hooks/use-environment"
import { useNamespace } from "../hooks/use-namespace"
import { ALL_ENVIRONMENTS_LABEL, environmentLabel } from "../lib/environment"
import { useQueryParams } from "../lib/router"

/** The select's value while the URL names several environments. */
const MULTIPLE = "__several__"

/**
 * The deployment-environment selector, in the header beside the project one.
 *
 * In the header for the same reason its neighbour is: it is not one view's
 * filter but a statement about which deployment the whole session is about, and
 * every view that can honour it honours the same choice.
 *
 * **Renders nothing when there is nothing to choose between.** A Maple whose
 * services set no `deployment.environment.name` — which is most local runs —
 * offers exactly one environment, `unknown`, and a control that can only say
 * "All environments" or "Unknown" is a control with no choice in it. So the
 * single-environment case stays hidden, `unknown` included: it earns its place
 * in the header only once there is a *named* environment to tell it apart from,
 * which is exactly when a reader needs to ask which rows forgot to say.
 */
export function EnvironmentSelect() {
	// Scoped to the header project when one is chosen, so it only offers the
	// environments that project actually reports.
	const [namespace] = useNamespace()
	const environments = useLocalEnvironments(namespace)
	const [environment, setEnvironment] = useEnvironment()
	// Harbr: the Logs facet can include several environments (`env` repeated);
	// the header then names how many rather than pretending to be the first.
	const [query] = useQueryParams()
	const selected = [...new Set(query.getAll("env").filter(Boolean))]
	const multiple = selected.length > 1

	const options = environments.data ?? []
	// A selected environment that has gone quiet is still selected — it has to
	// stay listed, or the control would read "All environments" while the views
	// below it were filtered to something the reader can no longer see.
	const missingSelection = environment !== undefined && !options.includes(environment)
	if (options.length < 2 && !missingSelection && !multiple) return null

	return (
		<span className="flex items-center gap-1.5" title="Filter every view by deployment.environment">
			<LayersIcon size={13} className="text-muted-foreground" />
			<NativeSelect
				size="sm"
				aria-label="Environment"
				value={multiple ? MULTIPLE : (environment ?? "")}
				title={multiple ? selected.join(", ") : undefined}
				onChange={(event) => setEnvironment(event.target.value || undefined)}
			>
				<NativeSelectOption value="">{ALL_ENVIRONMENTS_LABEL}</NativeSelectOption>
				{multiple ? (
					<NativeSelectOption value={MULTIPLE} disabled>
						{selected.length} environments
					</NativeSelectOption>
				) : null}
				{missingSelection && !multiple ? (
					<NativeSelectOption value={environment}>
						{environmentLabel(environment)}
					</NativeSelectOption>
				) : null}
				{options.map((option) => (
					<NativeSelectOption key={option} value={option}>
						{environmentLabel(option)}
					</NativeSelectOption>
				))}
			</NativeSelect>
		</span>
	)
}
