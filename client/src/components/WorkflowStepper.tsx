import { WORKFLOW_STEPS, type WorkflowStepKey } from '../types'

/** Phases shipped so far; steps from later phases are shown locked. */
const SHIPPED_PHASE = 5

export default function WorkflowStepper({ current }: { current: WorkflowStepKey }) {
  return (
    <ol className="stepper">
      {WORKFLOW_STEPS.map((step, i) => (
        <li key={step.key} className={`step ${step.key === current ? 'step-current' : ''}`}>
          <span className="step-num">{i + 1}</span>
          <span className="step-label">{step.label}</span>
          <span className="step-lock">
            {step.phase <= SHIPPED_PHASE ? 'Available' : `Available in Phase ${step.phase}`}
          </span>
        </li>
      ))}
    </ol>
  )
}
