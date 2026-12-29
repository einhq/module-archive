import { Navigate, useSearchParams } from 'react-router-dom';
import { UNIDENTIFIED_TAB } from '../components/UnknownPeople.tsx';

/** `/people/unknown`: the People page's Unidentified tab, with the order, the filter and the open review of the address kept. */
export default function UnknownPeoplePage() {
  const [params] = useSearchParams();
  const next = new URLSearchParams(params);
  next.set('tab', UNIDENTIFIED_TAB);
  return <Navigate to={`/people?${next}`} replace />;
}
